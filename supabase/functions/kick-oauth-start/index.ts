import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function getServiceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const parsed = JSON.parse(keys);
      if (typeof parsed.default === "string") return parsed.default;
    } catch {
      // Use the explicit error below.
    }
  }
  throw new Error("Missing Supabase server secret key");
}

function randomBase64Url(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

Deno.serve(async (req) => {
  if (req.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const clientId = Deno.env.get("KICK_CLIENT_ID");
    const redirectUri = Deno.env.get("KICK_REDIRECT_URI");
    if (!supabaseUrl || !clientId || !redirectUri) {
      throw new Error("Missing OAuth configuration secrets");
    }

    const supabase = createClient(supabaseUrl, getServiceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const state = randomBase64Url(32);
    const verifier = randomBase64Url(64);
    const challenge = await sha256Base64Url(verifier);

    const { error } = await supabase.from("nwa_kick_oauth_states").insert({
      state,
      code_verifier: verifier,
    });
    if (error) throw error;

    const authorize = new URL("https://id.kick.com/oauth/authorize");
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "user:read events:subscribe",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }).toString();

    return Response.redirect(authorize.toString(), 302);
  } catch (error) {
    console.error("Kick OAuth start failed:", error instanceof Error ? error.message : "Unknown error");
    return Response.json({ error: "Could not start KICK authorization. Check Supabase secrets and OAuth SQL setup." }, { status: 500 });
  }
});
