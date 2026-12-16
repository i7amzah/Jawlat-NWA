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

function page(title: string, message: string, ok = false): Response {
  const safeTitle = title.replace(/[&<>"]/g, "");
  const safeMessage = message.replace(/[&<>"]/g, "");
  const color = ok ? "#48ff18" : "#ff7777";
  return new Response(
    `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><body style="margin:0;background:#070b07;color:#f2fff0;font-family:Tahoma,Arial,sans-serif;display:grid;min-height:100vh;place-items:center"><main style="max-width:520px;margin:24px;padding:28px;background:#101810;border:1px solid #294527;border-radius:16px;text-align:center"><div style="font-size:12px;color:${color};font-weight:bold;margin-bottom:16px">جولة NWA · KICK</div><h1 style="font-size:24px">${safeTitle}</h1><p style="line-height:2;color:#b9c8b5">${safeMessage}</p><a href="https://i7amzah.github.io/Jawlat-NWA/" style="display:inline-block;margin-top:12px;padding:12px 20px;background:#48ff18;color:#071007;text-decoration:none;border-radius:9px;font-weight:bold">العودة إلى جولة NWA</a></main></body></html>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

Deno.serve(async (req) => {
  if (req.method !== "GET") return page("طلب غير صالح", "طريقة الطلب غير مدعومة.");

  try {
    const url = new URL(req.url);
    const oauthError = url.searchParams.get("error");
    if (oauthError) return page("لم تكتمل الموافقة", "تم إلغاء ربط حساب KICK أو رفضت الموافقة. ارجع للموقع وحاول مرة أخرى.");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) return page("بيانات ناقصة", "لم يصل رمز التفويض أو قيمة التحقق من KICK.");

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const clientId = Deno.env.get("KICK_CLIENT_ID");
    const clientSecret = Deno.env.get("KICK_CLIENT_SECRET");
    const redirectUri = Deno.env.get("KICK_REDIRECT_URI");
    if (!supabaseUrl || !clientId || !clientSecret || !redirectUri) {
      throw new Error("Missing OAuth configuration secrets");
    }

    const supabase = createClient(supabaseUrl, getServiceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: stateRow, error: stateError } = await supabase
      .from("nwa_kick_oauth_states")
      .select("state, code_verifier, created_at")
      .eq("state", state)
      .maybeSingle();
    if (stateError) throw stateError;
    if (!stateRow) return page("انتهت جلسة الربط", "الرابط غير صالح أو تم استخدامه مسبقاً. ابدأ الربط من جديد.");
    if (Date.now() - new Date(stateRow.created_at).getTime() > 10 * 60 * 1000) {
      await supabase.from("nwa_kick_oauth_states").delete().eq("state", state);
      return page("انتهت مهلة الربط", "مرّت أكثر من 10 دقائق. ابدأ الربط من جديد.");
    }

    const { error: deleteError } = await supabase
      .from("nwa_kick_oauth_states")
      .delete()
      .eq("state", state);
    if (deleteError) throw deleteError;

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code_verifier: stateRow.code_verifier,
    });
    const tokenResponse = await fetch("https://id.kick.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || typeof tokenData.access_token !== "string") {
      console.error("KICK token exchange rejected:", tokenResponse.status);
      return page("تعذّر إكمال الربط", "KICK لم يقبل طلب التفويض. تأكد من تطابق رابط إعادة التوجيه والصلاحيات ثم أعد المحاولة.");
    }

    const userResponse = await fetch("https://api.kick.com/public/v1/users", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userData = await userResponse.json();
    const user = Array.isArray(userData.data) ? userData.data[0] : null;
    if (!userResponse.ok || !user || (typeof user.user_id !== "number" && typeof user.user_id !== "string") || typeof user.name !== "string") {
      console.error("KICK user lookup failed:", userResponse.status);
      return page("تم التفويض لكن تعذّر تحديد القناة", "تحقق من صلاحية قراءة الحساب (user:read) ثم أعد الربط.");
    }

    const userId = String(user.user_id);
    const username = user.name;
    const expiresIn = Number(tokenData.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
      return page("تعذّر حفظ الجلسة", "KICK أعاد مدة صلاحية غير صالحة. أعد المحاولة.");
    }

    const { error: streamerError } = await supabase
      .from("nwa_streamers")
      .upsert(
        { kick_user_id: userId, kick_username: username, updated_at: new Date().toISOString() },
        { onConflict: "kick_user_id" },
      );
    if (streamerError) throw streamerError;

    const { error: tokenError } = await supabase
      .from("nwa_kick_tokens")
      .upsert({
        kick_user_id: userId,
        kick_username: username,
        access_token: tokenData.access_token,
        refresh_token: typeof tokenData.refresh_token === "string" ? tokenData.refresh_token : null,
        token_type: typeof tokenData.token_type === "string" ? tokenData.token_type : "Bearer",
        scope: typeof tokenData.scope === "string" ? tokenData.scope : "user:read events:subscribe",
        expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: "kick_user_id" });
    if (tokenError) throw tokenError;

    // Create the webhook subscriptions for this authenticated channel.
    // With a user access token, Kick infers the broadcaster from the token.
    const requiredEvents = [
      { name: "chat.message.sent", version: 1 },
      { name: "livestream.status.updated", version: 1 },
    ];
    const subscriptionResponse = await fetch("https://api.kick.com/public/v1/events/subscriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method: "webhook", events: requiredEvents }),
    });
    const subscriptionText = await subscriptionResponse.text();
    let subscriptionData: Record<string, unknown> = {};
    try {
      subscriptionData = JSON.parse(subscriptionText);
    } catch {
      // Keep the response status for the diagnostic message below.
    }

    if (!subscriptionResponse.ok) {
      console.error("KICK event subscription request failed:", subscriptionResponse.status, subscriptionText);
      return page(
        "تم ربط الحساب لكن الاشتراك لم يكتمل",
        `تم حفظ الحساب، لكن KICK رفض إنشاء اشتراكات الأحداث (HTTP ${subscriptionResponse.status}). تأكد من تفعيل Webhooks ووضع رابط webhook الصحيح في إعدادات تطبيق KICK، ثم أعد محاولة الربط.`,
      );
    }

    const subscriptionResults = Array.isArray(subscriptionData.data)
      ? subscriptionData.data as Array<Record<string, unknown>>
      : [];
    const successfulNames = new Set(
      subscriptionResults
        .filter((item) => typeof item.subscription_id === "string" && !item.error)
        .map((item) => item.name)
        .filter((name): name is string => typeof name === "string"),
    );
    const missingEvents = requiredEvents
      .filter((event) => !successfulNames.has(event.name))
      .map((event) => event.name);

    if (missingEvents.length > 0) {
      console.error("KICK event subscriptions incomplete:", JSON.stringify(subscriptionResults));
      return page(
        "تم ربط الحساب لكن الاشتراكات غير مكتملة",
        `تم حفظ الحساب، لكن لم نتأكد من تفعيل الأحداث التالية: ${missingEvents.join("، ")}. راجع إعدادات Webhooks في تطبيق KICK ثم أعد محاولة الربط.`,
      );
    }

    return page("تم ربط حساب KICK بنجاح", "تم حفظ الحساب وتفعيل استقبال رسائل الشات وتحديث حالة البث بنجاح.", true);
  } catch (error) {
    console.error("Kick OAuth callback failed:", error instanceof Error ? error.message : "Unknown error");
    return page("حدث خطأ أثناء الربط", "تعذّر إكمال الربط من الخادم. راجع إعدادات Supabase وأعد المحاولة.");
  }
});
