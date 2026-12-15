# إعداد ربط KICK OAuth — جولة NWA

هذا الإعداد يجهّز رابط إعادة التوجيه وتبادل رمز التفويض على الخادم. لا تضع Client Secret أو مفاتيح Supabase في ملفات الموقع أو GitHub.

## 1) رابط إعادة التوجيه الذي تسجّله في تطبيق KICK

```
https://qpfevdytauxlerawiicm.supabase.co/functions/v1/kick-oauth-callback
```

يجب أن يكون الرابط في إعدادات KICK مطابقاً تماماً لقيمة `KICK_REDIRECT_URI` في أسرار Supabase.

## 2) تحديث قاعدة البيانات

في مشروع Supabase الخاص بجولة NWA، افتح SQL Editor وشغّل محتوى الملف:

`supabase/oauth-schema.sql`

هذا ينشئ جدولاً لحالات PKCE المؤقتة وجدولاً خاصاً برموز KICK. لا تمنح anon أو authenticated صلاحية الوصول إليهما.

## 3) إعداد أسرار Supabase

من إعدادات المشروع > Edge Functions > Secrets أضف:

- `KICK_CLIENT_ID` = معرّف العميل من تطبيق KICK.
- `KICK_CLIENT_SECRET` = سر العميل من تطبيق KICK.
- `KICK_REDIRECT_URI` = رابط إعادة التوجيه أعلاه.

لا ترسل قيمة `KICK_CLIENT_SECRET` أو أي مفتاح سري في المحادثة، ولا تضعها في GitHub.

## 4) نشر دوال OAuth

أنشئ دالتين في Edge Functions، وانسخ محتوى الملفين كما هما من المستودع:

- `supabase/functions/kick-oauth-start/index.ts` باسم `kick-oauth-start`
- `supabase/functions/kick-oauth-callback/index.ts` باسم `kick-oauth-callback`

عطّل خيار Verify JWT للدالتين، مثل دالة `kick-webhook`، ثم انشرهما. الدالتان تستخدمان مفتاح Supabase الخادمي داخل بيئة Edge Functions فقط.

## 5) بدء التفويض

بعد تشغيل الدالتين وضبط الأسرار، افتح هذا الرابط لبدء تسجيل الدخول والموافقة من حساب KICK المخوّل:

```
https://qpfevdytauxlerawiicm.supabase.co/functions/v1/kick-oauth-start
```

سيحوّلك إلى شاشة موافقة KICK، ثم يعود إلى رابط إعادة التوجيه. لا تختبر رابط callback مباشرة بكتابة عنوانه؛ يجب أن يأتيه code وstate من عملية التفويض.

## ملاحظات

- النطاقات المطلوبة مبدئياً: `user:read` و`events:subscribe`.
- هذا يجهّز تسجيل الدخول وحفظ رمز الحساب بشكل خادمي آمن.
- لا يعني ذلك أن اشتراكات أحداث الشات أو لوحة اللعب الحية أصبحت جاهزة؛ تفعيل اشتراكات الأحداث وربط واجهة الموقع بالوقت الحقيقي خطوة لاحقة.
