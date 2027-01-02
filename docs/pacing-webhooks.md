# Pacing callbacks

Set RJ_PACING_WEBHOOKS to a JSON object mapping workspace IDs to approved public HTTPS callback URLs without credentials, query strings or fragments. Configure RJ_INTERVIEW_SIGNING_SECRET with at least 32 random bytes. Restrict outbound network access to approved destinations.

Set webhookUrl on the create request and supply a stable Idempotency-Key. After the database commit, the receiver gets the summary without the transcript. Verify x-rj-signature as sha256= followed by the hex HMAC-SHA256 over the exact UTF-8 body. Deduplicate by the record ID and revision in Idempotency-Key. A delivery failure returns 503 after persistence. Replaying the original create with its key delivers the current revision without another create charge.
