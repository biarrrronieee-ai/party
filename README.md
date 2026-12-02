# Gather

Gather is a Vite app with Supabase Auth/Postgres/Realtime, Supabase Edge Functions, and LiveKit for optional voice/video calls.

## Local setup

1. Install Node.js 20+ and the Supabase CLI.
2. Install frontend packages with `npm install`.
3. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_LIVEKIT_URL`.
4. Run `npm run dev`.

The Supabase publishable/anon key is intended for browser use. Never put a Supabase service-role key, LiveKit API secret, or OpenAI key in `.env`, frontend code, or a Vercel `VITE_` variable.

## Supabase setup

1. Create a Supabase project and enable Email authentication.
2. Apply the database migration: `supabase/migrations/202612020001_gather.sql` (or run `supabase db push` after linking this folder).
3. Set the Supabase Auth Site URL and redirect URLs to your local URL and deployed Vercel domain.
4. Link the Supabase CLI to the project, then deploy the functions:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   supabase functions deploy join-room
   supabase functions deploy livekit-token
   supabase functions deploy ai-support
   ```

Supabase Edge Functions provide `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` at runtime. The service-role key is used only by the server-side functions and must never be exposed in the browser.

## LiveKit and AI secrets

Create a LiveKit project and configure `VITE_LIVEKIT_URL` with its WebSocket URL. Set the server-only keys as Supabase function secrets:

```sh
supabase secrets set LIVEKIT_API_KEY=YOUR_KEY LIVEKIT_API_SECRET=YOUR_SECRET OPENAI_API_KEY=YOUR_OPENAI_KEY
```

The LiveKit token function verifies the signed-in user and room membership before issuing a short-lived token. The app does not enable the camera or microphone until the user chooses to enable them. AI customer support runs in the `ai-support` Edge Function; its OpenAI key never reaches the browser.

## Deploy to Vercel

1. Import the project into Vercel or deploy it with the Vercel CLI.
2. Add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_LIVEKIT_URL` to the Vercel project environment.
3. Deploy. Vercel runs `npm run build` and serves `dist/`.
4. Add the final Vercel domain to Supabase Auth's allowed redirect URLs.

## Video link support

Room playback supports HTTPS direct MP4/WebM/OGV video URLs, YouTube embeds, and Vimeo embeds. Other links can be opened in a new tab, but playback depends on the provider allowing embedding. DRM-protected or login-restricted services (for example Netflix) cannot be promised inside the room. Direct video file playback is synchronized between room guests; embedded platforms may restrict synchronized playback or their player controls.

## Current scope

- Accounts, profiles, public/private rooms, invitation URLs, saved rooms, and room chat are persisted in Supabase.
- Room chat uses Supabase Realtime/Postgres Changes.
- Voice and camera use LiveKit; a LiveKit project is required.
- AI support is available to signed-in users after deploying the Edge Function and setting `OPENAI_API_KEY`.
- Human-agent escalation, abuse moderation, and production rate limiting are not included yet.
