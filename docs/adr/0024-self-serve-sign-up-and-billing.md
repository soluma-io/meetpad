# ADR-0024: Self-serve sign-up, trial and billing on a hosted server

A hosted MeetPad server can let people sign up their own organization: they prove an email address,
name the organization, get `{slug}.{base domain}`, try it, and pay per seat through Stripe. Sign-up
lives in the app, under `/start` on the product's own domain. It is off unless `SELF_SERVE_URL` is set, and billing is off
unless it has its own Stripe key, so a self-hosted server doesn't change.

Last updated: 2026-12-16

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** MeetPad maintainers
- **Related:** [ADR-0004](./0004-auth-better-auth.md), [ADR-0005](./0005-jobs-pg-boss-no-redis.md),
  [ADR-0016](./0016-payments-adapter.md), [ADR-0017](./0017-audit-log.md),
  [ADR-0023](./0023-many-organizations-in-one-server.md),
  [self-hosting](../03-architecture/self-hosting.md#self-serve-sign-up)

## Context

Since ADR-0023 one server holds many organizations, and only the server's operator makes them: with
the platform API or the command line. A visitor who wants to try hosted MeetPad has nowhere to start.

The forces:

- Every request belongs to the organization its host names. Someone signing up has none yet.
- Organizations made by a control plane are billed, or not, by that control plane. They must not get a
  trial, a notice or a deletion date from this.
- A paying customer's data must never be deleted, whatever Stripe events are lost or come late.
- Self-hosted servers stay as they are.

## Decision

1. **A front door at `/start`.** `SELF_SERVE_URL` (`https://example.com/start`) names a host that
   belongs to no organization. The proxy serves sign-up at `/start` and "find my sign-in" at
   `/start/login`, and answers 404 for everything else there. No organization can take that host. The
   rest of it can be a website's: whatever those pages load is below `/start` too, the app's scripts
   included, so one route at the reverse proxy is enough. Scripts carry that prefix on every host,
   because Next.js fixes it when the app is built; that is why the path is not a setting.
2. **An address is proven first**, by a six-digit code or by Google or Microsoft. An address the
   provider doesn't vouch for still gets a code. Only then can someone see which organization
   addresses are free, or create one.
3. **Creating uses what exists.** The organization is made by the same function as the platform API's,
   in one transaction with its first administrator, its trial and the welcome email. The browser moves to
   the organization's host with a single-use sign-in link of the existing kind.
4. **`hosted_account` is the switch.** An organization with a row in this table signed itself up.
   Trial, billing, pause and deletion read that row; no row means none of them applies.
5. **The state is computed, not stored:** `active`, `trial` or `paused` from the trial's end, the
   subscription's status and the time. There is no job that has to run for a trial to end.
6. **Billing has its own Stripe account and key** (`BILLING_STRIPE_*`), separate from the one that takes
   booking payments. Prices are configuration and go to Checkout inline. A live key is refused at
   startup unless `BILLING_STRIPE_LIVE=true`. Checkout charges in `BILLING_CURRENCY` only (Stripe's
   Adaptive Pricing is off), and takes a billing address and a tax number for the invoice. Tax is not calculated.
7. **Webhooks are hints.** On any event the server reads the subscription from Stripe and stores what it
   finds, so order, repeats and gaps don't matter. Seats are the accounts in use, brought to Stripe by a job.
8. **A pause stops new bookings only.** Booking pages show a neutral text. Existing bookings keep their
   emails and can be cancelled, and administrators can sign in and add billing.
9. **Deletion has to be certain.** It needs the pause, the whole retention period since the email that
   said so, a notice sent at least two days before, and Stripe's own answer that no subscription is
   live and no Checkout is open. If Stripe can't be asked, nothing is deleted. The period counts from
   the email, not from the trial's end, so switching billing on later gives everyone all of it.
10. **Nothing pauses where nothing can be bought.** Without a billing key a trial has no consequences.

11. **A trial can't mail strangers in bulk.** Until an organization pays, it can invite 50 addresses a
    day, and one address gets at most three such invitations a day from all of them together.

## Consequences

### Positive

- One sign-up, one way to create organizations and one way to sign in, shared with everything else.
- Prices, trial and retention change with the environment, without a release.

### Negative / costs

- The proxy has a third kind of host, with a list of paths to keep short.
- A website next to the front door shares its origin, so it has to be as trustworthy as the app.
- Google and Microsoft accept a fixed list of return addresses, so every organization's sign-in on such
  a server returns through the front door.
- The audit log's "no deletes" trigger has one exception: the tables' owner, for the rows of the one
  organization it is deleting.

### Follow-up work

- An analytics tool can read `funnel_event` or the `funnel.step` log lines. None is connected.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Sign-up in a marketing site, calling the platform API | No new host in the app | The site holds the platform token and its own codes and OAuth | A second sign-up to secure and maintain |
| A host of its own, such as `app.example.com` | No shared origin, no asset prefix | One more name for people to learn, and one fewer for organizations | One domain is easier to remember and to link to |
| Sign-up as a page of one ordinary organization | No proxy change | People signing up become that organization's accounts | Mixes strangers into an organization |
| Send people from `/login` straight to their organization | One step fewer | Tells anyone where a given address has an account | The sign-in addresses go to the inbox instead |
| Delete at a date written down in advance | Simple | A payment in between could be missed | A paying customer's data could go |

## References

- [Stripe Checkout, subscriptions](https://docs.stripe.com/payments/checkout/build-subscriptions)
- [Stripe customer portal](https://docs.stripe.com/customer-management)
