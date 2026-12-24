import { eq } from "drizzle-orm";
import type { Job, PgBoss } from "pg-boss";
import type { Database } from "@/db/client";
import { user } from "@/db/schema";
import { createIntegrationDeps } from "@/features/calendars/server/deps";
import { emailBranding } from "@/features/instance/email-branding";
import { getInstanceSettings } from "@/features/instance/server/service";
import { defaultLocale } from "@/lib/i18n/resolve";
import { createWebhookDeliverHandler } from "@/features/webhooks/server/deliver";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Mailer } from "@/lib/email/transport";
import type { Env } from "@/lib/env";
import { createSafeFetch } from "@/lib/integrations/safe-fetch";
import { smsSenderFromEnv } from "@/lib/integrations/sms";
import { asJobOrganization, enqueueWith } from "@/lib/jobs/enqueue";
import { entitlementsFor } from "@/lib/entitlements";
import { resolverTxtLookup } from "@/lib/tenant/dns";
import { domainDirectory } from "@/lib/tenant/domains";
import { organizationAppUrl } from "@/lib/tenant/origin";
import { isMultiTenant, requireOrganization } from "@/db/tenant";
import { createOrganizationMailers, type TransportFactory } from "@/features/mail/server/mailers";
import { senderFor } from "@/lib/tenant/offers";
import { type EmailRequest, QUEUES, SCHEDULES, sealEmail } from "@/lib/jobs/queues";
import type { EnqueueJob } from "./booking-effects";
import { createBookingEndedHandler } from "./booking-ended";
import { createBookingStartedHandler } from "./booking-started";
import { createFormNoBookingHandler } from "./form-no-booking";
import { createBookingProcessHandler } from "./booking-process";
import { createBillingSeatsHandler } from "./billing-seats";
import { createDelegationProvisionHandler } from "./delegation-provision";
import { createEmailSendHandler } from "./email-send";
import { createMaintenanceHandler } from "./maintenance";
import { createSmsSendHandler } from "./sms-send";
import { createPaymentDeadHandler, createPaymentExpireHandler, createPaymentRefundHandler, createPaymentTellHandler } from "./payments";
import { billingDeps, hasLiveSubscription } from "@/features/billing/server/service";
import { paymentFetch } from "@/features/payments/server/config";
import { closeUnpaidCheckout, type TxEnqueue } from "@/features/payments/server/service";
import { decideRefundForJob, tellRefund } from "@/features/payments/server/deletion";
import { sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import { createWorkflowRunHandler } from "./workflow-run";
import { createPlatformEventHandler } from "./platform-event";
import { createPlatformUsageHandler } from "./platform-usage";
import { createDomainRecheckHandler } from "./domain-recheck";
import { signupCipher } from "@/features/signup/server/mail";
import { createHostedLifecycleHandler } from "./hosted-lifecycle";
import { hostedTerms } from "@/features/hosted/server/account";
import { ServingCache } from "@/lib/tenant/status";
import { logger } from "@/lib/logger";

/**
 * `db` is the app's pool, which stamps each job's organization on its connections (ADR-0023);
 * `ownerDb` connects as the owner for the maintenance cron, which prunes across organizations.
 * A server with one URL passes the same database twice.
 */
export type WorkerDeps = {
  db: Database;
  ownerDb: Database;
  mailer: Mailer;
  from: string;
  cipher: Cipher;
  env: Env;
  /** Builds an organization's own SMTP transport (`smtp_override`); tests pass a stand-in. */
  createTransport?: TransportFactory;
};

/**
 * Queues whose jobs are dropped (completed without running) while their organization is suspended
 * or cancelled (ADR-0023, Stage 5): they act in the organization's name towards the outside
 * (workflows, SMS, webhooks, calendar delegation) or start such work, and a suspended organization
 * does nothing in its own name. Everything else keeps running: email (a booker still hears that a
 * booking was cancelled), `booking.process` (it settles changes made before the suspension, refunds
 * among them), every payment queue and its dead letter (money owed is returned), and
 * `platform.event` (the control plane hears about the suspension itself).
 */
export const DROPPED_WHEN_UNAVAILABLE: ReadonlySet<string> = new Set([
  QUEUES.workflowRun.name,
  QUEUES.smsSend.name,
  QUEUES.webhookDeliver.name,
  QUEUES.bookingStarted.name,
  QUEUES.bookingEnded.name,
  QUEUES.formNoBooking.name,
  QUEUES.delegationProvision.name,
]);

/**
 * Wraps a handler that already runs as its job's organization: on a server with several
 * organizations, a queue in DROPPED_WHEN_UNAVAILABLE skips the jobs of one that is not active.
 * A server with one organization never asks.
 */
export function dropWhenUnavailable<J extends { id: string }, R>(
  name: string,
  handler: (jobs: J[]) => Promise<R>,
  serves: () => Promise<boolean>,
): (jobs: J[]) => Promise<R | undefined> {
  if (!DROPPED_WHEN_UNAVAILABLE.has(name)) return handler;
  return async (jobs) => {
    if (!isMultiTenant() || (await serves())) return handler(jobs);
    for (const job of jobs) logger.info("job.dropped_organization_unavailable", { queue: name, jobId: job.id });
    return undefined;
  };
}

/** Registers every queue consumer and cron schedule on a started pg-boss worker instance. */
export async function registerWorkers(boss: PgBoss, deps: WorkerDeps): Promise<void> {
  // Every consumer runs as its job's organization (ADR-0023); the jobs it queues carry it on. The
  // status read runs as that organization too (the app role sees only its own row), cached briefly.
  const serving = new ServingCache();
  const work = ((name: string, ...rest: unknown[]) => {
    const handler = rest.pop() as (jobs: Job<unknown>[]) => Promise<unknown>;
    const guarded = dropWhenUnavailable(name, handler, () => serving.serves(deps.db));
    return (boss.work as (...args: unknown[]) => Promise<string>)(name, ...rest, asJobOrganization(guarded));
  }) as PgBoss["work"];
  /**
   * A consumer whose links (emails, SMS, calendar files) point at its job's organization: its
   * handler is made for each job, inside the job's organization, with that organization's origin
   * (ADR-0023). Handlers are plain closures over their deps, so this costs nothing.
   */
  const appUrlNow = () => organizationAppUrl(undefined, deps.env.APP_URL);
  const withAppUrl =
    <J>(build: (appUrl: string) => (jobs: J[]) => Promise<void>) =>
    async (jobs: J[]) =>
      build(await appUrlNow())(jobs);
  const enqueueEmail = async (email: EmailRequest, id?: string) => {
    await enqueueWith(boss, "emailSend", sealEmail(deps.cipher, email), id ? { id } : {});
  };
  const integrations = createIntegrationDeps({ db: deps.db, env: deps.env, cipher: deps.cipher, sendEmail: enqueueEmail });
  const enqueueJob: EnqueueJob = async (key, payload, options) => {
    await enqueueWith(boss, key, payload, options);
  };
  const enqueueInTx: TxEnqueue = async (tx, key, payload, options) => {
    await enqueueWith(boss, key, payload, { ...options, db: fromDrizzle(tx, sql) });
  };
  const payments = {
    decideRefund: (bookingId: string) => decideRefundForJob(deps.db, { enqueue: enqueueInTx, cipher: deps.cipher }, bookingId, Date.now()),
    tellRefund: (paymentId: string, refunded: number, email: EmailRequest) => tellRefund(deps.db, { enqueue: enqueueInTx, cipher: deps.cipher }, paymentId, refunded, email),
    closeUnpaid: (bookingId: string) => deps.db.transaction((tx) => closeUnpaidCheckout(tx, enqueueInTx, bookingId)),
  };
  const paymentJobs = { db: deps.db, cipher: deps.cipher, env: deps.env, fetch: paymentFetch, enqueue: enqueueInTx };

  // batchSize 1: a failure retries only that job, so already-done work is never repeated.
  // Throughput comes from concurrent consumers instead (plus LISTEN/NOTIFY wake-ups).
  // Retries and delayed jobs (reminders) send no NOTIFY, so the backstop poll stays short.
  const polling = { pollingIntervalSeconds: 1, notifyPollingIntervalSeconds: 2 };
  // With several organizations, each sends under its own name or through its own SMTP server
  // (ADR-0023, Stage 4); with one, mail goes out exactly as SMTP_* say.
  const mailers = createOrganizationMailers({
    db: deps.db,
    cipher: deps.cipher,
    mailer: deps.mailer,
    from: deps.from,
    // Each offer's sender (PLATFORM_SENDERS), else SMTP_FROM.
    senderFor: (offer) => senderFor(deps.env.platform, offer, deps.from),
    createTransport: deps.createTransport,
  });
  // Each job is settled on its own (perJobResults): a 5xx goes to the dead-letter queue at once.
  await work(
    QUEUES.emailSend.name,
    { batchSize: 1, includeMetadata: true, perJobResults: true, localConcurrency: 4, ...polling },
    createEmailSendHandler({
      ...deps,
      mailerFor: async () => (isMultiTenant() ? mailers.mailerFor(await requireOrganization()) : { mailer: deps.mailer, from: deps.from }),
      branding: async () => emailBranding(await getInstanceSettings(deps.db), await appUrlNow()),
      localeFor: (email) =>
        deps.db
          .select({ locale: user.locale })
          .from(user)
          .where(eq(user.email, email))
          .limit(1)
          .then((rows) => rows[0]?.locale ?? null),
      defaultLocale: async () => defaultLocale((await getInstanceSettings(deps.db)).defaultLocale, deps.env.DEFAULT_LOCALE),
    }),
  );
  await work(
    QUEUES.bookingProcess.name,
    { batchSize: 1, includeMetadata: true, localConcurrency: 2, ...polling },
    withAppUrl((appUrl) =>
      createBookingProcessHandler({ db: deps.db, cipher: deps.cipher, appUrl, authSecret: deps.env.AUTH_SECRET, integrations, enqueueEmail, enqueueJob, payments }),
    ),
  );
  const sms = smsSenderFromEnv(deps.env);
  const workflowFetch = createSafeFetch({ allowPrivate: deps.env.WEBHOOK_ALLOW_PRIVATE });
  await work(
    QUEUES.workflowRun.name,
    { batchSize: 1, localConcurrency: 2, ...polling },
    withAppUrl((appUrl) =>
      createWorkflowRunHandler({
        db: deps.db,
        appUrl,
        cipher: deps.cipher,
        enqueueEmail,
        enqueueJob,
        sms,
        fetch: workflowFetch,
        now: Date.now,
        allowPrivate: deps.env.WEBHOOK_ALLOW_PRIVATE,
      }),
    ),
  );
  await work(
    QUEUES.smsSend.name,
    { batchSize: 1, localConcurrency: 2, ...polling },
    createSmsSendHandler({
      db: deps.db,
      cipher: deps.cipher,
      sms,
      now: Date.now,
      perNumberDaily: deps.env.SMS_PER_NUMBER_DAILY,
      dailyLimit: deps.env.SMS_DAILY_LIMIT,
      serverDailyLimit: deps.env.SMS_SERVER_DAILY_LIMIT,
      // The job's organization's plan (none on a server with one organization).
      planDailyLimit: async () => (await entitlementsFor(deps.db)).smsDailyLimit,
    }),
  );
  await work(
    QUEUES.bookingEnded.name,
    { batchSize: 1 },
    createBookingEndedHandler({ db: deps.db, enqueueDelivery: (deliveryId) => enqueueJob("webhookDeliver", { deliveryId }, { id: deliveryId }) }),
  );
  const enqueueDelivery = (deliveryId: string) => enqueueJob("webhookDeliver", { deliveryId }, { id: deliveryId });
  await work(QUEUES.bookingStarted.name, { batchSize: 1 }, createBookingStartedHandler({ db: deps.db, enqueueDelivery }));
  await work(QUEUES.formNoBooking.name, { batchSize: 1 }, createFormNoBookingHandler({ db: deps.db, enqueueDelivery, enqueueJob, now: Date.now }));
  await work(
    QUEUES.webhookDeliver.name,
    { batchSize: 1, includeMetadata: true, localConcurrency: 4, ...polling },
    createWebhookDeliverHandler({ db: deps.db, cipher: deps.cipher, allowPrivate: deps.env.WEBHOOK_ALLOW_PRIVATE }),
  );
  await work(
    QUEUES.delegationProvision.name,
    { batchSize: 1, localConcurrency: 2, ...polling },
    createDelegationProvisionHandler({
      integrations,
      enqueuePerson: async (userId) => {
        await enqueueWith(boss, "delegationProvision", { userId });
      },
    }),
  );
  await work(QUEUES.paymentExpire.name, { batchSize: 1, ...polling }, createPaymentExpireHandler(paymentJobs));
  await work(QUEUES.paymentRefund.name, { batchSize: 1, ...polling }, createPaymentRefundHandler(paymentJobs));
  await work(QUEUES.paymentTell.name, { batchSize: 1, ...polling }, createPaymentTellHandler(paymentJobs));
  // A close or refund that spent its retries goes to the audit log, where an administrator sees it.
  await work(QUEUES.paymentExpire.deadLetter, { batchSize: 1, ...polling }, createPaymentDeadHandler(paymentJobs, "paymentExpire"));
  await work(QUEUES.paymentRefund.deadLetter, { batchSize: 1, ...polling }, createPaymentDeadHandler(paymentJobs, "paymentRefund"));
  // The control plane hears about organizations (ADR-0023, Stage 5); never dropped.
  await work(
    QUEUES.platformEvent.name,
    { batchSize: 1, ...polling },
    createPlatformEventHandler({ url: deps.env.PLATFORM_EVENTS_URL, secret: deps.env.PLATFORM_EVENTS_SECRET }),
  );
  // The sign-up host's mail (ADR-0024) belongs to no organization: MeetPad's own name and look, from
  // the sender of the offer its organizations get. Settled per job like `email.send`; its own retries
  // stay short (a code lives 10 minutes).
  await boss.work(
    QUEUES.signupEmail.name,
    { batchSize: 1, includeMetadata: true, perJobResults: true, localConcurrency: 2, ...polling },
    createEmailSendHandler({
      mailer: deps.mailer,
      from: senderFor(deps.env.platform, deps.env.selfServe?.offer ?? null, deps.from),
      cipher: signupCipher(deps.cipher),
    }),
  );
  // System work across organizations, on the owner's connection (no organization, no wrapper).
  await boss.work(QUEUES.maintenance.name, createMaintenanceHandler({ db: deps.ownerDb }));
  await boss.work(
    QUEUES.platformUsage.name,
    createPlatformUsageHandler({
      db: deps.ownerDb,
      enabled: Boolean(deps.env.PLATFORM_EVENTS_URL) && isMultiTenant(),
      enqueue: async (tx, payload) => {
        await enqueueWith(boss, "platformEvent", payload, { db: fromDrizzle(tx, sql) });
      },
    }),
  );
  await boss.work(
    QUEUES.domainRecheck.name,
    createDomainRecheckHandler({
      db: deps.ownerDb,
      lookup: resolverTxtLookup(deps.env.DOMAIN_DNS_SERVERS),
      enabled: isMultiTenant(),
      onChanged: () => domainDirectory().clear(),
    }),
  );
  await boss.work(QUEUES.billingSeats.name, createBillingSeatsHandler({ db: deps.ownerDb, billing: billingDeps(deps.env) }));
  await boss.work(
    QUEUES.hostedLifecycle.name,
    createHostedLifecycleHandler({
      db: deps.ownerDb,
      enabled: Boolean(deps.env.selfServe) && isMultiTenant(),
      terms: hostedTerms(deps.env),
      cipher: (organizationId) => deps.cipher.forOrganization(organizationId),
      enqueue: enqueueInTx,
      appUrl: (organizationId) => organizationAppUrl(organizationId, deps.env.APP_URL),
      hasLiveSubscription: (customerId) => hasLiveSubscription(customerId, billingDeps(deps.env)),
      onDeleted: () => domainDirectory().clear(),
    }),
  );
  for (const { queue, cron } of SCHEDULES) await boss.schedule(queue, cron);
}
