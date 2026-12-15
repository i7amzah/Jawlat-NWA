import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function pemToBytes(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function verifyKickSignature(
  messageId: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): Promise<boolean> {
  const keyResponse = await fetch("https://api.kick.com/public/v1/public-key");
  if (!keyResponse.ok) throw new Error("Could not load Kick webhook public key");
  const key = await crypto.subtle.importKey(
    "spki",
    pemToBytes(await keyResponse.text()),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signedBytes = new TextEncoder().encode(messageId + "." + timestamp + "." + rawBody);
  return await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64ToBytes(signature),
    signedBytes,
  );
}

function getServiceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const parsed = JSON.parse(keys);
      if (typeof parsed.default === "string") return parsed.default;
    } catch {
      // Continue to the explicit configuration error below.
    }
  }
  throw new Error("Missing Supabase server secret key");
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const rawBody = await req.text();
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const eventType = req.headers.get("Kick-Event-Type") ?? "";

    // Respond to Kick's webhook URL challenge during app setup.
    if (eventType === "webhook_callback_verification") {
      const challenge = payload.challenge;
      if (typeof challenge !== "string" || !challenge) {
        return Response.json({ error: "Missing challenge" }, { status: 400 });
      }
      return new Response(challenge, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const messageId = req.headers.get("Kick-Event-Message-Id");
    const timestamp = req.headers.get("Kick-Event-Message-Timestamp");
    const signature = req.headers.get("Kick-Event-Signature");
    if (!messageId || !timestamp || !signature) {
      return Response.json({ error: "Missing Kick signature headers" }, { status: 401 });
    }

    if (!await verifyKickSignature(messageId, timestamp, rawBody, signature)) {
      return Response.json({ error: "Invalid Kick signature" }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    if (!supabaseUrl) throw new Error("Missing SUPABASE_URL");
    const supabase = createClient(supabaseUrl, getServiceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    if (eventType === "chat.message.sent") {
      const broadcaster = payload.broadcaster as Record<string, unknown> | undefined;
      const sender = payload.sender as Record<string, unknown> | undefined;
      const content = payload.content;

      if ((typeof broadcaster?.user_id !== "number" && typeof broadcaster?.user_id !== "string") ||
          (typeof sender?.user_id !== "number" && typeof sender?.user_id !== "string") ||
          typeof sender.username !== "string" || typeof content !== "string") {
        return Response.json({ received: true, ignored: "incomplete chat event" });
      }

      const { error } = await supabase.rpc("nwa_process_kick_message", {
        p_broadcaster_user_id: String(broadcaster.user_id),
        p_message_id: messageId,
        p_sender_user_id: String(sender.user_id),
        p_sender_username: sender.username,
        p_content: content,
      });
      if (error) throw error;
    } else if (eventType === "livestream.status.updated") {
      const broadcaster = payload.broadcaster as Record<string, unknown> | undefined;
      const isLive = payload.is_live === true;
      if (typeof broadcaster?.user_id === "number" || typeof broadcaster?.user_id === "string") {
        const { data: streamer, error: streamerError } = await supabase
          .from("nwa_streamers")
          .update({ is_live: isLive, updated_at: new Date().toISOString() })
          .eq("kick_user_id", String(broadcaster.user_id))
          .select("id")
          .maybeSingle();
        if (streamerError) throw streamerError;

        if (streamer?.id) {
          const update: Record<string, unknown> = {
            stream_is_live: isLive,
            updated_at: new Date().toISOString(),
          };
          if (!isLive) {
            update.status = "finished";
            update.question_open = false;
          }
          const { error } = await supabase
            .from("nwa_games")
            .update(update)
            .eq("streamer_id", streamer.id)
            .in("status", ["waiting", "active"]);
          if (error) throw error;
        }
      }
    }

    return Response.json({ received: true });
  } catch (error) {
    console.error("Kick webhook processing failed:", error);
    return Response.json({ error: "Webhook processing failed" }, { status: 500 });
  }
});
