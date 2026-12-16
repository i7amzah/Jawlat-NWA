-- Jawlat NWA: ordered question progression.
-- Run once in the Supabase SQL Editor for project qpfevdytauxlerawiicm.

alter table private.nwa_question_keys
  add column if not exists question_order integer,
  add column if not exists question_text text,
  add column if not exists options jsonb,
  add column if not exists points integer;

with numbered as (
  select question_id,
         row_number() over (partition by game_id order by created_at, question_id)::integer as n
  from private.nwa_question_keys
  where question_order is null
)
update private.nwa_question_keys q
set question_order = numbered.n
from numbered
where q.question_id = numbered.question_id;

create unique index if not exists nwa_question_keys_game_order_idx
  on private.nwa_question_keys(game_id, question_order)
  where question_order is not null;

create or replace function public.nwa_process_kick_message(
  p_broadcaster_user_id text,
  p_message_id text,
  p_sender_user_id text,
  p_sender_username text,
  p_content text
) returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_streamer public.nwa_streamers%rowtype;
  v_game public.nwa_games%rowtype;
  v_message text := lower(trim(coalesce(p_content, '')));
  v_key private.nwa_question_keys%rowtype;
  v_next private.nwa_question_keys%rowtype;
  v_player public.nwa_players%rowtype;
begin
  insert into public.nwa_webhook_receipts(message_id, event_type)
  values (p_message_id, 'chat.message.sent')
  on conflict (message_id) do nothing;

  if not found then
    return jsonb_build_object('result', 'duplicate');
  end if;

  select * into v_streamer
  from public.nwa_streamers
  where kick_user_id = p_broadcaster_user_id;

  if not found then
    return jsonb_build_object('result', 'streamer_not_connected');
  end if;

  select * into v_game
  from public.nwa_games
  where streamer_id = v_streamer.id
    and stream_is_live = true
    and status in ('waiting','active')
  order by created_at desc
  limit 1
  for update;

  if not found then
    return jsonb_build_object('result', 'no_open_game');
  end if;

  if v_message in ('!دخول','!join') then
    if v_game.status <> 'waiting' then
      return jsonb_build_object('result', 'join_closed');
    end if;
    insert into public.nwa_players(game_id, kick_user_id, kick_username)
    values (v_game.id, p_sender_user_id, p_sender_username)
    on conflict (game_id, kick_user_id)
    do update set kick_username = excluded.kick_username;
    return jsonb_build_object('result', 'joined', 'username', p_sender_username);
  end if;

  if v_message in ('!انسحاب','!leave') then
    if v_game.status <> 'waiting' then
      return jsonb_build_object('result', 'leave_closed');
    end if;
    delete from public.nwa_players
    where game_id = v_game.id and kick_user_id = p_sender_user_id;
    return jsonb_build_object('result', 'left');
  end if;

  if v_game.status <> 'active' or not v_game.question_open
     or v_game.current_question_id is null or v_game.answered_by is not null then
    return jsonb_build_object('result', 'no_question_open');
  end if;

  select * into v_player
  from public.nwa_players
  where game_id = v_game.id and kick_user_id = p_sender_user_id;

  if not found then
    return jsonb_build_object('result', 'not_joined');
  end if;

  select * into v_key
  from private.nwa_question_keys
  where question_id = v_game.current_question_id and game_id = v_game.id;

  if not found then
    return jsonb_build_object('result', 'answer_key_missing');
  end if;

  if v_message = any (
    array(
      select lower(trim(answer))
      from unnest(v_key.accepted_answers) as accepted(answer)
    )
  ) then
    update public.nwa_players
    set score = score + coalesce(v_game.current_points, v_key.points, 0)
    where id = v_player.id;

    select * into v_next
    from private.nwa_question_keys
    where game_id = v_game.id
      and question_order > v_key.question_order
      and question_text is not null
      and options is not null
      and points is not null
    order by question_order
    limit 1;

    if found then
      update public.nwa_games
      set current_question_id = v_next.question_id,
          current_question_text = v_next.question_text,
          current_options = v_next.options,
          current_points = v_next.points,
          question_open = true,
          answered_by = null,
          answered_username = null,
          updated_at = now()
      where id = v_game.id;

      return jsonb_build_object(
        'result', 'correct',
        'username', p_sender_username,
        'points', coalesce(v_game.current_points, v_key.points, 0),
        'next_question', true
      );
    else
      update public.nwa_games
      set question_open = false,
          answered_by = p_sender_user_id,
          answered_username = p_sender_username,
          status = 'finished',
          updated_at = now()
      where id = v_game.id;

      return jsonb_build_object(
        'result', 'correct',
        'username', p_sender_username,
        'points', coalesce(v_game.current_points, v_key.points, 0),
        'next_question', false,
        'game_finished', true
      );
    end if;
  end if;

  return jsonb_build_object('result', 'incorrect');
end;
$$;

revoke all on function public.nwa_process_kick_message(text,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.nwa_process_kick_message(text,text,text,text,text)
  to service_role;
