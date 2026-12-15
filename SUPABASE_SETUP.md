# Jawlat NWA — Supabase + Kick setup

This repository is the public frontend. Backend credentials and Kick secrets must never be committed here.

## 1. Create a separate Supabase project

Create a new project just for Jawlat NWA. Do not reuse the NWA-Respect project's database unless you deliberately want to combine them.

## 2. Create the database

In the new Supabase project, open SQL Editor, create a New query, paste all of supabase/schema.sql, then click Run.

The schema keeps answer keys in a private schema. Anonymous viewers can read the public game board and scores, but browser visitors cannot create games, change questions, or award points directly.

## 3. Deploy the Kick webhook function

In Edge Functions, create a function named kick-webhook and paste the contents of supabase/functions/kick-webhook/index.ts, then deploy it.

The public webhook URL will be:

https://YOUR_PROJECT_REF.supabase.co/functions/v1/kick-webhook

The function has JWT verification disabled because Kick cannot send a Supabase user JWT. It verifies the Kick RSA webhook signature itself using Kick's current public key endpoint. Do not disable signature verification.

## 4. Secrets

Supabase normally provides its URL and backend secret to Edge Functions. Confirm that the function can read SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (legacy) or SUPABASE_SECRET_KEYS (current key dictionary).

Never put a service-role/secret key in this GitHub repository or in the browser.

## 5. Kick Developer app

Create a Kick developer app and enable Webhooks. Set its webhook URL to the Supabase function URL above. The streamer must authorize the app with the minimum scopes needed to read their identity and subscribe to events, including user:read and events:subscribe. The OAuth callback and subscription-management step are the next integration stage; webhook delivery is not active until those are configured.

Subscribe to chat.message.sent version 1 and livestream.status.updated version 1.

## Current integration status

The database schema and signed webhook receiver are prepared in this repository. They are not connected to a live Supabase project yet. The streamer OAuth flow, secure streamer control endpoints, and frontend realtime subscription must be configured before the complete game works live. Planned viewer commands: !دخول / !join and !انسحاب / !leave. Viewers do not need to open this website.

