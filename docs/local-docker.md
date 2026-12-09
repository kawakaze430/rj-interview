# RJ Interview local deployment

Use Node 24.22.3 and Supabase CLI 2.122.1. Docker Compose 2.24 or newer is required.
The existing checkout belongs to an isolated Cloud task. Use that checkout for development. Create a Git worktree only when explicitly requested.

## Start the database and application

From the repository root, start the Supabase CLI stack. It applies the SQL migrations and loads the six branded auth email templates.

```sh
npx supabase@2.122.1 start
cp .env.example .env
npx supabase@2.122.1 status
```

Fill the Supabase public, anon, and service-role values in the ignored .env file from the CLI output.
The browser uses http://127.0.0.1:54321. Containers use http://host.docker.internal:54321 through the host gateway.
Its Studio is normally available on port 54323.

```sh
docker compose -f docker-compose.local.yml config --quiet
docker compose -f docker-compose.local.yml up -d --build
curl --fail http://localhost:3000/
docker compose -f docker-compose.local.yml logs --tail=100 web
```

The public landing page works without provider credentials. Authentication and persisted interviews need Supabase.
Configure at least one LLM provider in .env to conduct interviews.
NEXT_PUBLIC variables are embedded during the image build. Rebuild after changing those values.
To use host port 8080, set WEB_PORT=8080 and NEXT_PUBLIC_APP_URL=http://localhost:8080 in .env before building.
On managed Cloud machines, use a free local port such as 3000 when 8080 is reserved.

## Optional voice relays

The primary relay uses Doubao TTS, Seed or Qwen recognition, and the configured relay LLM.
Fill DOUBAO_APP_ID, DOUBAO_ACCESS_TOKEN, and the chosen recognition/LLM keys, then enable its profile.

```sh
docker compose -f docker-compose.local.yml --profile voice up -d --build
```

The backup implementation uses Azure OpenAI Realtime. Set AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_API_KEY.
OPENAI_API_KEY configures the app LLM. The existing backup voice transport requires Azure credentials.

```sh
docker compose -f docker-compose.local.yml --profile openai-voice up -d --build
```

Both profiles can be enabled together. Browser-facing WebSocket endpoints default to ports 8766 and 8767.
For HTTPS deployments, configure wss endpoints through your own reverse proxy.

## Native development and checks

```sh
npm ci
npx tsc --noEmit
npm run lint
npm run test:web
npm run build
npm run dev
```

Use .env.local for native development, or the ignored .env for Compose.
Jina Reader is optional. A clean npm install needs access to cdn.sheetjs.com and the npm hosts already pinned in the lockfile.
Inter and Space Grotesk are bundled locally under their accompanying OFL notices.
No credentials belong in source control or Docker build arguments. Supabase anon keys are public client configuration.
To stop the app containers, run docker compose -f docker-compose.local.yml down.
To stop the local Supabase stack while retaining its data, run npx supabase@2.122.1 stop.

## Snapshot provenance and compatibility

This snapshot was imported from upstream main at 6f85feea999cff2b123366b1b85e634a7366037f.
The root MIT license and every vendor/braces file are retained byte for byte.
The @aural/braces package name/version, legacy browser storage keys, AURAL_ENV_FILE, TTS HTTP headers,
and relay protocol identifiers retain their existing spelling for compatibility.
Historical SQL migrations are retained. A new migration sets the default AI display name to RJ Interview.
