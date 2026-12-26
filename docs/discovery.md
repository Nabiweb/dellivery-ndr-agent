# Discovery note: NDR rescue pilot

## Problem
About 18% of COD shipments fail on the first attempt. The NDR desk (40 people, Gurugram) calls from a spreadsheet, reaches about 35% of customers, usually after the parcel is already marked for return. Each RTO costs the brand ₹150 to ₹200.

## Users
| Who | Needs |
|---|---|
| End customer (English, Hinglish, Hindi, Tamil) | Fix the delivery in two or three messages, or stop the messages |
| NDR desk (lead: Fatima) | See every conversation, take over, handle the exceptions |
| Ops head (Ritu) | Rescue rate and cost per rescue |
| TMS team (Karan) | No double bookings, stays inside 30 requests a minute |
| Brands, legal | No promises, no PII in third-party AI logs, STOP honoured |

## Today vs proposed
Today: courier marks NDR → desk calls from a sheet → often too late → RTO.
Proposed: NDR (webhook, with polling as backup) → agent messages the customer → customer confirms → TMS write-back → courier sees it next run. Unresolved cases go to the desk.

## Failure mix (2,000 pilot NDRs)
Not reachable 757 (38%), address issue 462 (23%), future delivery 270 (14%), refused 266 (13%), COD not ready 245 (12%).

## Success metrics
| Metric | Baseline | Target (4 weeks) | How measured |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | TMS shipment status. Needs a holdout group |
| Re-attempt success | unknown | above 70% | Delivered ÷ re-attempts booked, from TMS |
| Median time to resolve | unknown | under 2 h | Console |
| Reached within 30 min of failure | no | all NDRs | Timeline: attempted_at vs first message |
| Customers who reply | ~35% reached by phone | above 50% (our proposal) | Console |
| Cost per rescued shipment | unknown | under ₹10 | Messages and LLM tokens (rates are assumptions) |
| Wrong writes, double bookings | n/a | 0 | TMS audit against timeline |

The console's "rescued %" (re-attempt, address or prepaid ÷ contacted) is a leading indicator only. A rescue counts for real when the parcel is delivered.

## Scope
Chat in four languages, five failure reasons, re-attempt / address / prepaid / RTO / opt-out write-backs, one reminder, desk takeover, per-brand config.

## Not in scope
Real WhatsApp Business integration and template approval, voice calls, payment collection (the TMS sends the link), discounts or refunds, forward-delivery tracking, courier app changes.

## Trade-offs
- **Replies are fixed templates.** An LLM, if configured, only labels intent. It sounds less natural but cannot promise a refund.
- **Every write needs an explicit confirmation.** One extra message, far fewer wrong bookings.
- **One write per shipment and action.** Later changes go to a person.
- **Addresses are parsed by code** and never sent to the LLM. Unusual formats may need the desk.

## Risks
| Risk | Mitigation |
|---|---|
| Unseen phrasing is misread | LLM fallback, confirmation step, handoff after three unclear turns |
| TMS loses a response to a successful write | Same Idempotency-Key on every retry |
| 30 requests a minute limits volume (about 43,000 a day) | Webhook first, poll one page per tick, shared limiter |
| Customer not on the channel | Reminder, then desk; voice later |
| "Not ordered" from the wrong family member | Confirm before RTO; review these in week 1 |
| PII leaks in free text | Masking and address gating; heuristics, so audit prompts |

## Open questions for Dellivery
Does a confirmed prepaid switch also need a re-attempt booking? May a "not ordered" RTO be reversed, and until when? Who covers the desk outside office hours? Which brands go in the holdout?
