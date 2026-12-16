# ADR-0016: Payments through one instance account, a small adapter and Stripe Checkout over plain fetch

Paid event types charge through one Stripe account per MeetPad server. Core code talks to the
provider only through the adapter contract in `lib/payments/types.ts`; the Stripe adapter calls the
REST API with plain `fetch`. The signed webhook is the source of truth, and an expiry job asks the
provider before it releases an unpaid hold. Refunds are decided once and sent with idempotency keys.

Last updated: 2026-12-07

- **Status:** Accepted
- **Date:** 2026-12-07
- **Related:** [requirements PAY-001…005](../02-product/requirements.md#pay-payments),
  [integrations: Stripe Checkout](../03-architecture/integrations.md#stripe-checkout-pay-001005),
  [self-hosting: taking payments](../03-architecture/self-hosting.md#taking-payments),
  [ADR-0003](./0003-self-host-first-single-app.md), [ADR-0005](./0005-jobs-pg-boss-no-redis.md),
  [ADR-0006](./0006-caldav-first-calendar-strategy.md), [ADR-0019](./0019-organization-model.md)

## Context

Hosts want to take payment up front for a consultation or a session (PAY-001…005). The forces:

- **One server is one organization** (ADR-0019). The people who run the server also own the
  business that gets paid. The requirement's second clause, "users or teams connect their own
  Stripe account through Stripe Connect", comes from the hosted, multi-tenant model that
  ADR-0019 set aside.
- **Money must never be lost or taken twice.** A booker may pay in the last second of a hold, a
  webhook may arrive twice or late, a worker may crash between "decide the refund" and "send it",
  and a job may be retried.
- **Slots are scarce.** A booking that waits for payment must hold its slot (PAY-003), but an
  abandoned checkout must not block it for long.
- **Self-hosters configure at runtime** (ADR-0003). Keys come from the environment or from
  Administration, never from the build.
- The calendar and video adapters already use plain `fetch` with no provider SDKs (ADR-0006), with
  contract tests and in-memory fakes. Payments should be testable the same way, without a live
  Stripe account in CI.
- Until now `lib/integrations/types.ts` held a draft `PaymentAdapter` tied to per-user credentials
  (`ProviderContext<C>`), which no longer fits a single instance account.

## Decision

We will take payments through **one provider account per instance**, behind a **small adapter
contract**, with **Stripe Checkout** as the only implementation, called over **plain fetch**.

**Account.** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (both or neither) configure the
account. When they are not set, an administrator can enter both keys under **Settings > Payments**;
they are stored in the single-row `payment_settings` table, sealed with `ENCRYPTION_KEY` (AES-256-GCM,
a fixed AAD per field). The environment wins over saved keys. The account is read per request and
per job, so a key change applies at once. Without an account, paid event types can't be booked.

**Adapter contract** (`lib/payments/types.ts`, `PaymentAdapter`):

| Method | Purpose |
|---|---|
| `createCheckout(ctx, input)` | Opens a hosted checkout for one booking; returns `redirectUrl` and the provider's `externalId`. Our payment row id is the idempotency key. |
| `getCheckout(ctx, externalId)` | `open`, `paid` (with the captured payment id, amount, currency) or `expired`. |
| `expireCheckout(ctx, externalId)` | Stops a checkout from being paid; a finished checkout is left alone. |
| `parseWebhook(rawBody, headers, secret, now)` | Verifies the signature over the raw body, then reduces the event to `paid`, `failed`, `expired` or `refunded` (or `null` for events MeetPad ignores). Throws `WebhookSignatureError`. |
| `refund(ctx, { externalPaymentId, amount, idempotencyKey })` | Refunds an amount in minor units; the same key never refunds twice. |
| `keyMode(secretKey)` | `test` or `live`, for the admin screen. |

Errors are `PaymentProviderError` with `retryable` (network, 5xx, 429) so jobs know whether to
retry. A second provider (PAY-006, PayPal) is one more implementation of this interface plus a
value in the `payment_provider` enum. The old draft interface in `lib/integrations/types.ts` is
removed.

**Stripe over plain fetch** (`lib/payments/stripe.ts`). Form-encoded requests to
`/v1/checkout/sessions`, `/v1/checkout/sessions/{id}`, `/v1/checkout/sessions/{id}/expire` and
`/v1/refunds`, and an HMAC-SHA256 check of `Stripe-Signature` (`t=…,v1=…`, 300 s tolerance, constant-time
compare). Only fields that are stable across Stripe API versions are read, so the account's default
API version applies and webhook endpoints may use any version. `STRIPE_API_BASE` points the adapter
at stripe-mock or a local fake; it is for tests only.

**The webhook is the source of truth.** `POST /api/payments/stripe/webhook` acts only on a correctly
signed body. `checkout.session.completed` (when `payment_status` is `paid`) and
`checkout.session.async_payment_succeeded` confirm the booking: `accepted`, or `pending` when the
host confirms bookings. Only then do the usual emails, calendar events, workflows and webhooks run,
and `BOOKING_PAID` fires next to `BOOKING_CREATED` or `BOOKING_REQUESTED`.
`checkout.session.async_payment_failed` and `checkout.session.expired` release the slot.
Checkout excludes payment methods that settle days later (`excluded_payment_method_types`: bank
debits, US and NZ bank accounts, Boleto, OXXO, Konbini, Sofort, bank transfers), so a booker pays
with a card or wallet while the slot is held. A checkout that still finishes unpaid (a delayed
method not on that list) is `processing`: its hold stays until Stripe reports
`async_payment_succeeded` or `async_payment_failed`.
`charge.refunded` mirrors refunds made in the Stripe dashboard. Redirects back from Checkout
(`success_url`) only show a page; they never confirm anything.

**The hold and the expiry job ask the provider.** A paid booking is created `awaiting_payment`; its
`booking_host` rows are active, so the slot is held by the same exclusion constraint as any booking.
The pending payment row and its `payment.expire` job are written in the booking's own transaction,
so every hold ends even if the checkout never opens. `payment.expire` runs at the end of the hold (`PAYMENT_HOLD_MINUTES`, default 15). It asks Stripe
for the session first, so a payment that was made but whose webhook is late or lost still confirms
the booking, and a `processing` checkout keeps its hold. Otherwise it expires the session and asks once more (closing the race with a payment in
flight), and only then releases the booking: cancelled by the system, with no emails, since the
booker never had a confirmation. The session's own `expires_at` is a minute after the hold (within
the 30 minutes to 24 hours Stripe accepts), so MeetPad, not Stripe, decides when it ends. A
payment that still arrives for a released or cancelled booking is refunded in full.

**Refunds are decided once and sent with idempotency keys.** Cancelling or declining a paid
booking runs `decideRefund` in one transaction: it locks the payment row, computes the amount from
the event type's refund policy (`full`, `none`, or `notice`: full up to N hours before the start,
`latePercent` after; hosts, declines and released holds always refund in full), writes
`refunded_amount` and the new status, and enqueues `payment.refund` in the same transaction. The
same inputs give the same amount, so a retried job queues nothing new. `payment.refund` sends what
the provider hasn't refunded yet (`refunded_amount` − `provider_refunded_amount`) with the
idempotency key `refund:<paymentId>:<refunded_amount>`, so a retry after a timeout cannot refund
twice, and a refund already made in the Stripe dashboard counts towards the decision.

**Payments outlive their booking (0.18.0).** `payment.booking_id` is nullable with `ON DELETE SET
NULL`: when a booking goes with its host's account (or a past booking with its event type), the
payment row stays, unlinked, so `payment.refund`, `payment.expire` and the webhooks (`confirmPaid`
finds no booking to confirm and refunds in full) still resolve. Deleting an account (ADM-006)
cancels as the host: each cancellation decides the full refund of a paid booking (`decideRefundIn`)
or queues closing an unpaid booking's checkout in the same transaction, so a deletion that stops
part-way leaves no cancelled booking without its refund. Then the refunds of the host's earlier
cancelled or declined paid bookings that were not fully refunded are decided (a booker's
cancellation whose booking job never ran; `decideRefund` never lowers a decision). Then every open
checkout is closed inline, as `payment.expire` does it, and the user row is deleted, locking the
payment rows before the bookings (the order `confirmPaid` uses). (0.21.0: the deletion now
also sends the refunds inline and stops when Stripe can't be reached; see below.) A booking awaiting payment is never reassigned:
manual or API reassignment answers `AWAITING_PAYMENT`, and removing its organizer from a team with
"reassign" releases it instead.

**Every refund is told (0.20.0).** A payment that comes in for a booking that has ended
(released, cancelled before it was paid, or gone with its host's account) is refunded in full in
`confirmPaid`, and the same transaction queues the booker's email (`booking-cancelled` with the
refund line, booker only, no calendar part; job id `payment-refund-notice:<payment>`, so exactly
once). It is built from the booking while the booking exists. A booking deleted with its host's
account no longer does, so each cancellation in the deletion seals the notice on the open
payment (`payment.refund_notice_sealed`, AES-256-GCM with the payment id as associated data,
covered by key rotation); `confirmPaid` uses and clears it, and maintenance clears notices on
payments older than 30 days. A `payment.expire` or `payment.refund` job that spends its retries
lands in its dead-letter queue; the worker consumes `payment.expire.dead` and
`payment.refund.dead` and writes `payment.checkout_close_failed` or `payment.refund_failed` to
the audit log (system actor, reason, amount, Stripe ids), once per dead job.

**Every deletion settles (0.20.1).** Bookings are also deleted with their event type (personal or
team), with a managed template's member copies, with a copy taken from a member (`setManaged`), and
with a team's event types (`deleteTeam`). Each of these runs `settleBeforeDelete`
(`features/payments/server/deletion.ts`) in its deleting transaction, after locking the event type
rows (so no booking slips in after the upcoming-bookings check), then the payment rows, then their
bookings, before the cascade takes them: a paid request never confirmed is declined, every open checkout gets a close queued
(`payment-close-deleted:<payment>`), a cancelled or declined paid booking gets its refund decided
by its policy (`decideRefundAndTell`: when this call is the one that decides it, the booker's
email is queued too, `booking-cancelled` or `booking-rejected` with the refund line), and every
payment not paid keeps its sealed refund notice. After the commit the open checkouts are closed
inline (`closeAfterDelete`); the booking is gone by then, so a payment found is refunded in full.
Account deletion's final transaction runs `settleBeforeDelete` too (its refund decisions moved
there, so a booking job can't email beside them), and a booking job whose booking is deleted
while it decides the refund stops without emailing. Removing a member deletes no booking
(their copies are detached). Callers that pass no payment dependencies get the web process's own
(`deletionPayments`), resolved only when a deletion finds payment rows.

**A refund decided, not told yet (0.20.2).** The booking job decides the refund before its
calendar sync and emails after it, so a sync that fails transiently leaves a refund decided but
not told while the job waits to retry; a deletion then found it decided and stayed silent, and the
retry found the booking gone. The job now decides through `decideRefundForJob`, which, when it is
the call that raises the refund, seals the booker's notice on the paid payment
(`refund_notice_sealed`) in the deciding transaction. The job clears it (`refundTold`) once the
booker's email is queued (on a last attempt that could not queue it, the notice stays). `settleBeforeDelete` treats a paid payment carrying a notice as owed: it queues
the notice and clears it. The job's email to the booker about a refund and the deletion's notice share one job id
(`refundDecidedJobId`: the payment and the amount going back), so if the deletion lands between
the job's emails and its clearing, or the job is retried after its emails, the queue keeps one. A job that finds its paid booking deleted after the sync stops, as it
does after deciding. Maintenance counts such a notice's 30 days from the refund decision
(`refunded_at`), not from the payment, so a booking paid long before keeps it through the retries.

**A refund is told once, durably (0.24.0).** `payment.refund_told_amount` records the refund the
booker has been told of (0 when told that nothing goes back; null until told). Every path that
emails the booker about a refund sets it in the transaction that queues the email and skips a
refund already told: the booking job (`tellRefund`, which replaces `refundTold`), a deletion
(`queueDecidedRefundNotice`), a late payment's notice (`queueRefundNotice`) and an account
deletion's cancellations. So a job retried after it told the booker, or a deletion long after the
email job's row was pruned, emails nobody again; a refund raised later (a more generous policy) is
told again. A paid booking cancelled with nothing to refund is told too: `decideRefundForJob`
keeps the notice for a zero refund, and `decideRefundAndTell` tells any cancelled or declined paid
booking not told yet, so a booking deleted mid-sync still gets its "no refund under the host's
cancellation policy" email. Migration 0036 records bookers told more than a day before the upgrade.

**Account deletion settles with the provider first (0.24.0).** Deleting an account no longer goes
ahead when Stripe can't be reached. After cancelling the upcoming bookings (each refund decided in
its cancelling transaction) and deciding and telling the refunds of earlier cancellations
(`settleBeforeDelete` in its own transaction), it closes every open checkout and sends every refund
due inline (`expirePayment`, `sendRefund`), waits, and reads the rows again. Anything still open or
due stops it with `AccountDeletionStopped` (`provider_failed`): nothing is deleted, the account's
`disabled_at` is put back, the bookings cancelled so far stay cancelled and their attendees are
emailed, and a second attempt carries on. With payments switched off and money to settle it is
refused before anything changes (`payments_off`). Payment rows stay, unlinked, as before.

**A deletion's emails can't be lost, and a booker's own job tells them (0.27.1).** Account
deletion queued its attendees' cancellation emails after its transactions, so a process stopping
in between (longer since the provider step) lost them. Each cancelling transaction now queues them
(`queueCancelledEmails` in `features/account/server/service.ts`), with the refund and its told
marker; the booker's carries `refundDecidedJobId`. The settle before the provider step
(`settleBeforeDelete` with `deferTelling`) no longer tells the bookers of bookings someone else
cancelled or declined: it decides the refund (so the provider step sends it) and keeps the notice
on the payment as owed, the way `decideRefundForJob` does. If the deletion stops, the booking's own
job tells them with its full cancellation email (calendar cancellation included); if it goes
through, its final transaction tells them (the job then finds the booking gone). A `payment.tell`
job queued 30 minutes ahead (`queueTellFallback`, also queued by `decideRefundForJob`) tells any
refund still untold, for a booking whose job ran before the refund was decided or died. A request
the settle itself declines has no job, so it is told at once.

**A charge other than the price is kept and reviewed (0.24.0).** When the provider reports a paid
amount or currency other than the payment row's, `confirmPaid` still confirms the booking (the
money arrived) and, in the same transaction, sets `amount`/`currency` to what was charged and keeps
the price in `expected_amount`/`expected_currency`, so refunds (computed from `amount`) match the
money that moved, and writes `payment.amount_mismatch` to the audit log (system actor, both amounts,
Stripe ids). A charge that can't be an amount (not positive, not an ISO currency, below what was
already refunded or told) leaves `amount` at the price; the mismatch is still recorded. The host
(row badge, a note in the booking's sheet) and administrators (Settings > Payments, "To review")
see it until one of them marks it as checked (`reviewed_at`, audit `payment.reviewed`). The REST
API's payment object exposes the three columns.

**Scope cuts.** One price per event type for all durations. Paid event types can't have seats or
be recurring. Bookings a host makes for someone (REST API, booking any time) are not charged. A
paid booking's reschedule moves the payment to the new booking; nobody pays twice. A booking still
awaiting payment can't be rescheduled (it would come out confirmed and unpaid), only cancelled.
`PAYMENT_HOLD_MINUTES` is 5 to 1380 minutes: a Checkout Session lasts 24 hours at most and must
outlive the hold.

## Consequences

### Positive

- One account and two environment variables: the common self-hosted case (one business, one
  Stripe account) is set up in minutes, with test keys for a dry run.
- No Stripe SDK in the image or the dependency audit; the adapter is about 200 lines and its
  requests are checked against Stripe's OpenAPI description by stripe-mock
  (`tests/integration/stripe-contract.int.test.ts`).
- Paying, expiry, late payments, duplicate webhooks and refunds are tested end to end against an
  in-memory fake (`tests/integration/payments.int.test.ts`), and the E2E suite drives the booking
  page against the same fake served over HTTP (`tests/e2e/fake-stripe-server.ts`).
- Lost or late webhooks don't lose money: the expiry job confirms paid sessions, and a payment
  for a released slot goes back automatically.
- Core booking code knows nothing about Stripe; a second provider is an adapter.

### Negative

- People in a team can't be paid into their own Stripe accounts (no Stripe Connect). A server
  that needs that is one organization per payee, or waits for a follow-up.
- We track Stripe's API ourselves instead of getting typed updates from an SDK. Reading only
  stable fields and the contract tests keep that small, but a Stripe change can still need a fix.
- A hold blocks the slot for up to `PAYMENT_HOLD_MINUTES` even when the booker abandons the
  checkout at once (unless they cancel from the booking page).
- In a rare race a booker pays just as the hold ends and the slot is released; that payment is
  refunded in full instead of confirming a booking whose time may be gone.

### Follow-ups

- Stripe Connect per user or team, if hosted multi-organization mode ever comes back (ADR-0019).
- `PAYMENT_*` webhook triggers beyond `BOOKING_PAID` (refunds) if receivers ask for them
  (PAY-005).
- PayPal as a second adapter (PAY-006).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Official Stripe SDK (`stripe` npm package) | Typed requests, built-in signature check and retries | A large dependency for five endpoints; pins an API version; breaks the "no provider SDKs" rule of the other adapters; harder to point at a fake | Plain fetch plus contract tests against stripe-mock cover the same ground |
| Stripe Payment Links | No API calls to create a payment | One link per price, not per booking: no per-booking metadata, no expiry tied to the hold, no idempotent creation; a link can be paid twice | Can't tie a payment to exactly one held booking |
| Stripe Connect (per user or team accounts) | Each host is paid directly; platform fees possible | OAuth onboarding, per-account webhooks and keys, platform account requirements; only makes sense for a multi-tenant hosted service | One server is one organization (ADR-0019); left as a follow-up |
| Trust the success redirect instead of the webhook | Simpler, no public webhook endpoint | The redirect can be forged or never happen (closed tab); no signature | Money state must come from a signed source |
| Poll the provider on a schedule instead of webhooks | Works without a public URL | Slow confirmation, many API calls | Kept only as the safety net at the end of each hold |

## References

- Stripe Checkout Sessions: <https://docs.stripe.com/api/checkout/sessions>
- Stripe webhook signatures: <https://docs.stripe.com/webhooks#verify-events>
- Stripe idempotent requests: <https://docs.stripe.com/api/idempotent_requests>
- stripe-mock: <https://github.com/stripe/stripe-mock>
