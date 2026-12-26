# Dellivery NDR rescue agent

Contacts customers after a failed delivery, in English, Hinglish, Hindi or Tamil, fixes what can be fixed and writes the outcome to the TMS. No runtime dependencies.

Docs: [discovery](docs/discovery.md) · [architecture](docs/architecture.md) · [walkthrough notes](docs/walkthrough.md)

## Run locally
```
npm test
npm run mock                      # local TMS on :4000
TMS_BASE_URL=http://localhost:4000 TMS_API_KEY=x OPS_PASSWORD=demo npm start
```
Open http://localhost:3000/ops.html.

## Deploy on Vercel
1. vercel.com/new → import this repo → Framework preset "Other" → no build command.
2. Project → Storage → add **Upstash for Redis** (free plan) and connect it. This sets the storage variables. Without it the API returns 503.
3. Settings → Environment Variables:
   - `TMS_API_KEY`: `curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'Content-Type: application/json' -d '{"name":"pilot"}'`
   - `APP_SECRET`, `CRON_SECRET`: long random strings
   - `OPS_PASSWORD`: console login
   - `EVAL_HOOKS`: `true`
   - `PUBLIC_URL`: your deployment URL
   - Optional: `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (any OpenAI-compatible endpoint)
4. Redeploy, then check `/api/health` shows `"durableStore":true`.

## Reminders and polling
In GitHub → Settings → Secrets and variables → Actions, add `APP_URL` and `CRON_SECRET`. The `tick` workflow then calls the app about every 10 minutes (GitHub may run it late). Set `AUTO_CONTACT=true` only when the app should message new NDRs by itself. For instant events, register the webhook once:
```
curl -X POST $APP_URL/api/ops/webhook -H "Authorization: Bearer $OPS_PASSWORD"
```

## Check against the real sandbox
Actions → `sandbox-smoke` → Run workflow (or `node scripts/smoke-sandbox.mjs`). It creates a throwaway tenant and runs five conversations.

## Test hooks
With `EVAL_HOOKS=true`: `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`, as in the brief.

## Accuracy
Put the pilot pack's `sample_conversations.jsonl` in `data/` and run `npm run eval`.

| Set | Rules only |
|---|---|
| 300 samples (rules were built from these) | 300/300 |
| 12 new paraphrases, first run | 5/12 |
| Same 12 after widening the rules | 12/12 |

Expect real accuracy on unseen messages to be well below the sample score. Configure an LLM to narrow the gap; that path has only been tested with a stubbed model.

## Known limits
- Built from the two-page API doc. Response shapes are assumed until the smoke test passes.
- "₹ per rescue" uses an assumed message price (`MESSAGE_INR`).
- The chat is a web chat, not WhatsApp. No voice calls.
- Reminder sweep and console list read every conversation: fine for a pilot, not for full volume.
