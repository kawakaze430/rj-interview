# R04-F01 durable coach worker

The authenticated coach POST stores a normalized create intent in PostgreSQL before returning the SSE accepted frame. A request can process its own leased intent immediately. A separate supervised worker can recover accepted jobs if a request/process disappears. The existing atomic state/usage RPC remains the only default session creation write; retries of the same actor/key/input can therefore finish a job without duplicating a session or charge.

Deploy prerequisites (not applied by this PR): the Foundation state/usage migrations and `202612220001_mock_coach_jobs.sql`. Run the worker alongside the web application via an existing process supervisor:

```sh
node --import tsx scripts/mock-coach-worker.ts
```

The worker requires server-only `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the deployment's secret store. Do not place them in browser code. On shutdown the worker stops claiming; lease expiry allows a replacement process to resume. A bounded retry policy and per-workspace outstanding count prevent indefinite retained pending work. Completed/terminal intents clear the candidate input; identity metadata remains for idempotency. The route still validates tenant, actor, payload version, and permissions before accepting work. Existing clients can reconnect by retrying the same create body and idempotency key; the persisted session is returned after completion.

Use the disposable PostgREST workflow to verify recovery and stale lease fencing, tenant separation, single usage charge, and the real signed-in browser flow. The worker is not activated against any production service by CI.
