-- Jawlat NWA: isolated Supabase schema for Kick chat game
-- Run this file in the SQL Editor of the NEW Jawlat NWA project.

create extension if not exists pgcrypto;
create schema if not exists private;

create table if not exists public.nwa_streamers (
  id uuid primary key default gen_random_uuid(),
  kick_user_id text not null unique,
  kick_username text not null,
  is_live boolean not null default false,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.nwa_games (
  id uuid primary key default gen_random_uuid(),
  streamer_id uuid not null references public.nwa_streamers(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting','active','finished')),
  stream_is_live boolean not null default false,
  selected_categories text[] not null default '{}',
  current_question_id uuid,
  current_question_text text,
  current_options jsonb,
  current_points integer check (current_points is null or current_points > 0),
  question_open boolean not null default false,
  answered_by text,
  answered_username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists nwa_games_streamer_status_idx
  on public.nwa_games(streamer_id, status, created_at desc);

create table if not exists public.nwa_players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.nwa_games(id) on delete cascade,
  kick_user_id text not null,
  kick_username text not null,
  score integer not null default 0 check (score >= 0),
  joined_at timestamptz not null default now(),
  unique (game_id, kick_user_id)
);

create index if not exists nwa_players_game_score_idx
  on public.nwa_players(game_id, score desc, joined_at asc);

create table if not exists public.nwa_webhook_receipts (
  message_id text primary key,
  event_type text not null,
  received_at timestamptz not null default now()
);

-- Correct answers stay in a non-exposed schema and are never sent to viewers.
create table if not exists private.nwa_question_keys (
  question_id uuid primary key,
  game_id uuid not null references public.nwa_games(id) on delete cascade,
  correct_option smallint not null check (correct_option between 0 and 3),
  accepted_answers text[] not null default '{}',
  created_at timestamptz not null default now()
);

revoke all on schema private from public, anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;
grant usage on schema private to service_role;
grant all on all tables in schema private to service_role;

alter table public.nwa_streamers enable row level security;
alter table public.nwa_games enable row level security;
alter table public.nwa_players enable row level security;
alter table public.nwa_webhook_receipts enable row level security;
alter table private.nwa_question_keys enable row level security;

drop policy if exists "Public can read streamer status" on public.nwa_streamers;
create policy "Public can read streamer status"
  on public.nwa_streamers for select to anon, authenticated using (true);

drop policy if exists "Public can read game board state" on public.nwa_games;
create policy "Public can read game board state"
  on public.nwa_games for select to anon, authenticated using (true);

drop policy if exists "Public can read player scores" on public.nwa_players;
create policy "Public can read player scores"
  on public.nwa_players for select to anon, authenticated using (true);

-- No public INSERT/UPDATE/DELETE policies are intentionally created.
grant select on public.nwa_streamers, public.nwa_games, public.nwa_players to anon, authenticated;
revoke all on public.nwa_webhook_receipts from anon, authenticated;

create or replace view public.nwa_public_game_state
with (security_invoker = true) as
select
  g.id as game_id,
  s.kick_username,
  s.is_live,
  g.status,
  g.stream_is_live,
  g.selected_categories,
  g.current_question_id,
  g.current_question_text,
  g.current_options,
  g.current_points,
  g.question_open,
  g.answered_username,
  g.updated_at
from public.nwa_games g
join public.nwa_streamers s on s.id = g.streamer_id;

grant select on public.nwa_public_game_state to anon, authenticated;

-- The webhook Edge Function calls this RPC after verifying Kick's signature.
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
    set score = score + v_game.current_points
    where id = v_player.id;

    update public.nwa_games
    set question_open = false,
        answered_by = p_sender_user_id,
        answered_username = p_sender_username,
        updated_at = now()
    where id = v_game.id and question_open = true and answered_by is null;

    return jsonb_build_object('result', 'correct', 'username', p_sender_username, 'points', v_game.current_points);
  end if;

  return jsonb_build_object('result', 'incorrect');
end;
$$;

revoke all on function public.nwa_process_kick_message(text,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.nwa_process_kick_message(text,text,text,text,text)
  to service_role;
