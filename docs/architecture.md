# Architecture

```
TMS --webhook / polling--> orchestrator (src/agent.js) --> web chat (public/chat.html)
 ^                               |                  \--> ops console (public/ops.html)
 └── idempotent write-back ------┘        store: Upstash Redis (timeline, ledger, opt-outs)
```

| File | Job |
|---|---|
| src/tms.js | Shared sliding-window limit, backoff, Retry-After, pagination, write ledger |
| src/nlu.js | Intent, language, date, slot and address parsing |
| src/llm.js | Optional intent fallback on masked text |
| src/agent.js | State machine, reminders, opt-out, takeover, metrics |
| src/templates.js | Every customer-facing sentence, in four languages |

## No double bookings
1. A write happens only after the customer confirms.
2. A per-conversation lock serialises messages.
3. A ledger entry per tenant, shipment, NDR and action blocks a different second write.
4. The Idempotency-Key is derived from that entry and the payload, so retries, even hours later, reuse it.
5. If the result is unknown the customer is told it is unconfirmed, and the next tick retries quietly.
