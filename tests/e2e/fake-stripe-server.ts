import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatMoney } from "@/lib/payments/money";
import { createFakeStripe, type FakeSession, type FakeStripe, type FakeSubscription } from "../integration/fakes/stripe";

/**
 * A stand-in for Stripe for the E2E suite: the in-memory fake (tests/integration/fakes/stripe.ts)
 * served over HTTP, plus a hosted checkout page.
 *
 * - `/v1/*` answers the API calls the Stripe adapter makes (point the app's STRIPE_API_BASE here).
 * - `GET /pay/<session>`: the checkout page (amount, **Pay**, **Back**). Pay marks the session paid,
 *   POSTs the signed `checkout.session.completed` webhook to the app and then redirects to the
 *   session's success_url; Back redirects to its cancel_url.
 * - For MeetPad's own subscriptions (ADR-0024) the same checkout page starts a subscription, and
 *   `GET /portal/<n>` stands in for the customer portal (**Cancel plan**, **Return**). Their events go
 *   to the app's billing endpoint, signed with a secret of its own.
 * - Test hooks: `POST /__expire/<session>` (Stripe expired it: sends `checkout.session.expired`),
 *   `GET /__sessions/<session>`, `GET /__refunds`, `GET /__health`.
 *
 * Run: `npx tsx tests/e2e/fake-stripe-server.ts` with FAKE_STRIPE_PORT (default 12112), APP_URL
 * (where webhooks go, default http://localhost:3000), STRIPE_WEBHOOK_SECRET (default
 * whsec_e2e_fake) and BILLING_STRIPE_WEBHOOK_SECRET (default whsec_e2e_billing), the same secrets the
 * app is given. Test mode only: it accepts sk_test_ keys.
 * - It stops with its run: give FAKE_STRIPE_STOP_WITH the pid of the process it serves (the lab,
 *   Playwright's runner) and it exits once that process is gone. It also exits once its own file
 *   is gone, when the worktree it ran from was removed.
 */

export const DEFAULT_PORT = 12112;
/** The `default` organization's endpoint: the E2E world runs in it (the old path is checked in tenant-payments.int). */
export const WEBHOOK_PATH = "/api/payments/stripe/webhook/default";
export const BILLING_WEBHOOK_PATH = "/api/billing/stripe/webhook";
const MAX_BODY = 1024 * 1024;

export type FakeStripeServerOptions = {
  /** 0 picks a free port. */
  port: number;
  /** The app's origin; webhooks go to `${appUrl}${WEBHOOK_PATH}`. */
  appUrl: string;
  webhookSecret: string;
  /** Signs the events about MeetPad's own subscriptions; default `webhookSecret`. */
  billingWebhookSecret?: string;
  /** Origin of the checkout links handed to the app; defaults to http://localhost:<port>. */
  publicUrl?: string;
  /** Prefix for session ids, so a restarted fake never reuses an id the app's database still has. */
  idPrefix?: string;
  /** Delivers the webhooks (tests replace it). */
  fetch?: typeof fetch;
  log?: (line: string) => void;
};

export type FakeStripeServer = {
  server: Server;
  /** http://localhost:<port> */
  url: string;
  stripe: FakeStripe;
  close(): Promise<void>;
};

type Delivery = { ok: boolean; status: number; body: string };

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "€50.00": the amount as the checkout page shows it. */
export function sessionAmount(session: Pick<FakeSession, "amount_total" | "currency">): string {
  return formatMoney(session.amount_total, session.currency.toUpperCase(), "en");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; padding: 0 1rem; color: #111; background: #fff; }
  .amount { font-size: 2rem; font-weight: 600; margin: 0.5rem 0 1.5rem; }
  form { display: inline; }
  button { font: inherit; padding: 0.5rem 1.25rem; margin-right: 0.5rem; border-radius: 0.375rem; border: 1px solid #444; background: #fff; color: #111; cursor: pointer; }
  button.primary { background: #4338ca; border-color: #4338ca; color: #fff; }
  .note { color: #444; font-size: 0.875rem; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

export function checkoutPage(session: FakeSession): string {
  const amount = sessionAmount(session);
  const id = encodeURIComponent(session.id);
  if (session.status !== "open") {
    return page("Checkout unavailable", `<h1>This checkout is no longer available</h1>\n<p class="note">Session ${escapeHtml(session.id)} is ${escapeHtml(session.status)}.</p>`);
  }
  return page(
    `Pay ${amount}`,
    `<p class="note">Test mode: fake Stripe Checkout</p>
<h1>${escapeHtml(session.description || "Payment")}</h1>
<p class="amount">${escapeHtml(amount)}</p>
<p class="note">${escapeHtml(session.customer_email)}</p>
<form method="post" action="/pay/${id}/pay"><button type="submit" class="primary">Pay</button></form>
<form method="post" action="/pay/${id}/back"><button type="submit">Back</button></form>`,
  );
}

/** The customer portal, reduced to what MeetPad has to notice: the plan can be cancelled. */
export function portalPage(path: string, subscription: FakeSubscription | undefined): string {
  const plan = subscription
    ? `<p class="note">${escapeHtml(subscription.status)}, ${subscription.items.data[0].quantity} seats${subscription.cancel_at_period_end ? ", ends with the period" : ""}</p>`
    : `<p class="note">No plan</p>`;
  return page(
    "Manage billing",
    `<p class="note">Test mode: fake Stripe portal</p>
<h1>Manage billing</h1>
${plan}
${subscription && !subscription.cancel_at_period_end ? `<form method="post" action="${path}/cancel"><button type="submit">Cancel plan</button></form>` : ""}
<form method="post" action="${path}/return"><button type="submit" class="primary">Return</button></form>`,
  );
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function plainHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(", ");
  }
  return headers;
}

function send(res: ServerResponse, status: number, body: string, contentType: string, extra: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", ...extra });
  res.end(body);
}

const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
const html = (res: ServerResponse, status: number, body: string) => send(res, status, body, "text/html; charset=utf-8");
const redirect = (res: ServerResponse, location: string) => send(res, 303, "", "text/plain", { location });

export async function startFakeStripeServer(options: FakeStripeServerOptions): Promise<FakeStripeServer> {
  const log = options.log ?? (() => {});
  const deliverWith = options.fetch ?? fetch;
  const appUrl = options.appUrl.replace(/\/+$/, "");
  // Set once the port is known: the checkout links carry it.
  const state: { stripe?: FakeStripe; origin: string } = { origin: "" };

  /** POSTs a signed event to the app, the way Stripe delivers it. */
  async function deliver(event: { body: string; headers: Headers }, to = WEBHOOK_PATH): Promise<Delivery> {
    try {
      const response = await deliverWith(`${appUrl}${to}`, {
        method: "POST",
        headers: Object.fromEntries(event.headers.entries()),
        body: event.body,
        signal: AbortSignal.timeout(60_000),
      });
      const body = await response.text();
      log(`webhook -> ${response.status} ${body.slice(0, 200)}`);
      return { ok: response.ok, status: response.status, body };
    } catch (error) {
      log(`webhook failed: ${(error as Error).message}`);
      return { ok: false, status: 0, body: (error as Error).message };
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const fake = state.stripe!;
    const origin = state.origin;
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", origin).pathname;
    log(`${method} ${path}`);

    if (path === "/__health") return json(res, 200, { ok: true });
    if (path === "/favicon.ico") return send(res, 204, "", "text/plain");

    if (path.startsWith("/v1/")) {
      const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
      const response = await fake.fetch(`${origin}${req.url}`, { method, headers: plainHeaders(req), body });
      return send(res, response.status, await response.text(), response.headers.get("content-type") ?? "application/json");
    }

    if (path === "/__refunds" && method === "GET") return json(res, 200, fake.refunds);

    const sessionRoute = /^\/__sessions\/([^/]+)$/.exec(path);
    if (sessionRoute && method === "GET") {
      const session = fake.sessions.get(decodeURIComponent(sessionRoute[1]));
      return session ? json(res, 200, session) : json(res, 404, { error: { message: "No such checkout.session" } });
    }

    const expireRoute = /^\/__expire\/([^/]+)$/.exec(path);
    if (expireRoute && method === "POST") {
      const id = decodeURIComponent(expireRoute[1]);
      const session = fake.sessions.get(id);
      if (!session) return json(res, 404, { error: { message: "No such checkout.session" } });
      if (session.status !== "open") return json(res, 409, { error: { message: `The session is ${session.status}` } });
      const delivery = await deliver(fake.expire(id));
      return json(res, delivery.ok ? 200 : 502, { session: id, status: fake.sessions.get(id)!.status, webhook: delivery });
    }

    const payRoute = /^\/pay\/([^/]+)(?:\/(pay|back))?$/.exec(path);
    if (payRoute) {
      const id = decodeURIComponent(payRoute[1]);
      const action = payRoute[2];
      const session = fake.sessions.get(id);
      if (!session) return html(res, 404, page("Not found", "<h1>This checkout doesn't exist</h1>"));
      if (!action && method === "GET") {
        // Like Stripe: a finished checkout sends the booker on instead of asking again.
        if (session.status === "complete") return redirect(res, session.success_url);
        return html(res, session.status === "open" ? 200 : 410, checkoutPage(session));
      }
      if (action === "back" && method === "POST") return redirect(res, session.cancel_url);
      if (action === "pay" && method === "POST") {
        if (session.status !== "open") return html(res, 409, checkoutPage(session));
        const endpoint = session.mode === "subscription" ? BILLING_WEBHOOK_PATH : WEBHOOK_PATH;
        const delivery = await deliver(fake.pay(id), endpoint);
        if (!delivery.ok) {
          // Loud on purpose: a test should fail here, not on a page that waits for a webhook.
          return html(
            res,
            502,
            page("Webhook failed", `<h1>The webhook was not accepted</h1>\n<p>${escapeHtml(`${appUrl}${endpoint} answered ${delivery.status}: ${delivery.body.slice(0, 500)}`)}</p>`),
          );
        }
        return redirect(res, session.success_url);
      }
    }

    const portalRoute = /^(\/portal\/(\d+))(?:\/(cancel|return))?$/.exec(path);
    const portal = portalRoute && fake.portals[Number(portalRoute[2]) - 1];
    if (portalRoute && portal) {
      const [, base, , action] = portalRoute;
      const subscription = [...fake.subscriptions.values()].findLast((s) => s.customer === portal.customer && s.status !== "canceled");
      if (!action && method === "GET") return html(res, 200, portalPage(base, subscription));
      if (action === "return" && method === "POST") return redirect(res, portal.return_url);
      if (action === "cancel" && method === "POST" && subscription) {
        const delivery = await deliver(fake.cancel(subscription.id), BILLING_WEBHOOK_PATH);
        return delivery.ok ? redirect(res, base) : html(res, 502, page("Webhook failed", "<h1>The webhook was not accepted</h1>"));
      }
    }

    return json(res, 404, { error: { message: `Unrecognized request URL (${method} ${path})` } });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      log(`error: ${(error as Error).stack ?? String(error)}`);
      if (!res.headersSent) json(res, 500, { error: { message: (error as Error).message } });
      else res.end();
    });
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(options.port, () => resolveListen());
  });
  const { port } = server.address() as AddressInfo;
  state.origin = `http://localhost:${port}`;
  const publicUrl = (options.publicUrl ?? state.origin).replace(/\/+$/, "");
  const stripe = createFakeStripe({
    checkoutBase: `${publicUrl}/pay`,
    portalBase: `${publicUrl}/portal`,
    webhookSecret: options.webhookSecret,
    billingWebhookSecret: options.billingWebhookSecret,
    idPrefix: options.idPrefix,
  });
  state.stripe = stripe;

  return {
    server,
    url: state.origin,
    stripe,
    close: () => new Promise<void>((resolveClose, reject) => server.close((error) => (error ? reject(error) : resolveClose()))),
  };
}

/** Is process `pid` still there? (Signal 0 only asks; EPERM means it is, under another user.) */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Calls `onGone` once, as soon as process `pid` has ended or `file` no longer exists; checks every
 * `everyMs`. The fake runs detached (`npx tsx … &`), so nothing else stops it when the run that
 * started it is killed or its worktree is removed.
 */
export function stopWith({ pid, file, everyMs, onGone }: { pid?: number; file: string; everyMs: number; onGone: () => void }): NodeJS.Timeout {
  const timer = setInterval(() => {
    if ((pid !== undefined && !alive(pid)) || !existsSync(file)) {
      clearInterval(timer);
      onGone();
    }
  }, everyMs);
  timer.unref();
  return timer;
}

function main() {
  const port = Number(process.env.FAKE_STRIPE_PORT ?? DEFAULT_PORT);
  // The run it serves (the lab script, or Playwright's runner): stop when that process is gone.
  const runPid = Number(process.env.FAKE_STRIPE_STOP_WITH) || undefined;
  startFakeStripeServer({
    port,
    appUrl: process.env.APP_URL ?? "http://localhost:3000",
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_e2e_fake",
    billingWebhookSecret: process.env.BILLING_STRIPE_WEBHOOK_SECRET ?? "whsec_e2e_billing",
    publicUrl: process.env.FAKE_STRIPE_PUBLIC_URL,
    idPrefix: `${Date.now().toString(36)}${randomBytes(2).toString("hex")}_`,
    log: (line) => console.log(`[fake-stripe] ${line}`),
  })
    .then((fake) => {
      console.log(`[fake-stripe] listening on ${fake.url}, webhooks to ${process.env.APP_URL ?? "http://localhost:3000"}${WEBHOOK_PATH}`);
      const stop = () => {
        // A webhook still being delivered must not keep it up.
        setTimeout(() => process.exit(0), 1000).unref();
        return fake.close().finally(() => process.exit(0));
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      const everyMs = Number(process.env.FAKE_STRIPE_CHECK_MS) || 2000;
      stopWith({
        pid: runPid,
        file: fileURLToPath(import.meta.url),
        everyMs,
        onGone: () => {
          console.log("[fake-stripe] its run or its worktree is gone: stopping");
          void stop();
        },
      });
    })
    .catch((error: unknown) => {
      console.error(`[fake-stripe] could not start: ${(error as Error).message}`);
      process.exit(1);
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
