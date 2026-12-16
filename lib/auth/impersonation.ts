import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getIP, sessionMiddleware } from "better-auth/api";
import { deleteSessionCookie, expireCookie, setSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { user } from "@/db/schema";
import { type AuditInput, actorLabel, recordAudit, recordAuditSafely } from "@/features/audit/server/record";
import { impersonationStartedEmail } from "@/features/impersonation/server/email";
import type { EmailRequest } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { authEndpointVerdict, decideStart, IMPERSONATION_SECONDS, impersonationStatus, type Refusal, type StartRefusal } from "./impersonation-policy";

/**
 * Impersonation (ADM-016, ADR-0022) as a small Better Auth plugin, modelled on the admin plugin's
 * impersonate/stop endpoints (which MeetPad does not enable: it has its own roles):
 *
 * - `POST /impersonation/start` `{ userId, write, reason }`: an admin's own session signs in as a
 *   member who allowed it (`decideStart`). The new session carries `impersonatedBy` and
 *   `impersonationWrite`, lasts an hour and is never refreshed; the admin's session token waits in
 *   a signed cookie. The member gets an email about it (`sendEmail`), which never fails the start.
 * - `POST /impersonation/stop`: ends the impersonated session and gives the admin theirs back.
 * - A before hook on every endpoint: an impersonated session may only read its session, sign out
 *   and stop; with changes allowed it may do more, but never touch how the member signs in.
 */

export const ADMIN_SESSION_COOKIE = "impersonator_session";

export type ImpersonationOptions = {
  db: Database;
  /** The instance requires two-factor and this admin hasn't set it up: no admin powers yet. */
  twoFactorPending?: (person: { twoFactorEnabled?: boolean | null }) => Promise<boolean>;
  now?: () => number;
  /**
   * Tells the member by email that an admin signed in as them (queues it). A failure is logged and
   * never fails or undoes the start.
   */
  sendEmail?: (request: EmailRequest) => Promise<void>;
  /** The instance's address, for the email's link to Settings > Security. */
  appUrl?: string;
};

const START_MESSAGES: Record<StartRefusal | "TWO_FACTOR_PENDING", string> = {
  NOT_ADMIN: "Only instance administrators can sign in as a member.",
  TWO_FACTOR_PENDING: "Set up two-factor sign-in first.",
  NOT_FOUND: "This account no longer exists.",
  SELF: "You can't sign in as yourself.",
  TARGET_ADMIN: "Administrators can't be signed in as.",
  TARGET_DISABLED: "This account is disabled.",
  NO_CONSENT: "This member hasn't allowed administrators to sign in as them.",
  WRITE_NOT_ALLOWED: "This member allows viewing only.",
};

const REFUSALS: Record<Refusal, { code: string; message: string }> = {
  read_only: { code: "IMPERSONATION_READ_ONLY", message: "You're viewing as this member; changes are off." },
  account_security: { code: "IMPERSONATION_ACCOUNT_SECURITY", message: "Signed in as a member, you can't change how they sign in." },
};

const startBody = z.object({
  userId: z.string().min(1).max(100),
  write: z.boolean().default(false),
  reason: z.string().trim().min(1).max(500),
});

type Ctx = {
  request?: Request;
  headers?: Headers;
  context: { options: Parameters<typeof getIP>[1] };
};

const requestMeta = (ctx: Ctx): Pick<AuditInput, "ip" | "userAgent"> => {
  const headers = ctx.request?.headers ?? ctx.headers;
  return { ip: headers ? getIP(headers, ctx.context.options) : null, userAgent: headers?.get("user-agent") ?? null };
};

async function person(db: Database, id: string) {
  const [row] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      disabledAt: user.disabledAt,
      twoFactorEnabled: user.twoFactorEnabled,
      impersonationConsent: user.impersonationConsent,
      timeZone: user.timeZone,
      timeFormat: user.timeFormat,
    })
    .from(user)
    .where(eq(user.id, id));
  return row ?? null;
}

export function impersonation({ db, twoFactorPending = async () => false, now = Date.now, sendEmail, appUrl }: ImpersonationOptions) {
  return {
    id: "meetpad-impersonation",
    init() {
      return {
        options: {
          databaseHooks: {
            session: {
              update: {
                // Better Auth slides a session's expiry forward on use; an impersonated one keeps its hour.
                before: async (data, context) => {
                  if ("expiresAt" in data && context?.context.session?.session.impersonatedBy) return { data: { expiresAt: undefined } };
                },
              },
            },
          },
        },
      };
    },
    endpoints: {
      startImpersonation: createAuthEndpoint("/impersonation/start", { method: "POST", body: startBody, use: [sessionMiddleware] }, async (ctx) => {
        const current = ctx.context.session;
        const [actor, target] = await Promise.all([person(db, current.user.id), person(db, ctx.body.userId)]);
        const mode = ctx.body.write ? "write" : "read";
        const impersonating = Boolean((current.session as { impersonatedBy?: string | null }).impersonatedBy);
        const decision = decideStart({ actor: { ...(actor ?? { id: current.user.id }), impersonating }, target, mode });
        if (!decision.ok) throw new APIError("FORBIDDEN", { message: START_MESSAGES[decision.reason], code: decision.reason });
        if (await twoFactorPending(actor ?? {})) throw new APIError("FORBIDDEN", { message: START_MESSAGES.TWO_FACTOR_PENDING, code: "TWO_FACTOR_PENDING" });
        if (!actor || !target) throw new APIError("NOT_FOUND", { message: START_MESSAGES.NOT_FOUND, code: "NOT_FOUND" });

        const startedAt = new Date(now());
        const endsAt = new Date(startedAt.getTime() + IMPERSONATION_SECONDS * 1000);
        const session = await ctx.context.internalAdapter.createSession(
          target.id,
          true,
          { impersonatedBy: actor.id, impersonationWrite: mode === "write", expiresAt: endsAt, createdAt: startedAt },
          true,
        );
        if (!session) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not start the session." });
        try {
          await recordAudit(db, {
            action: "impersonation.started",
            actor: { id: actor.id, label: actorLabel(actor) },
            target: { type: "user", id: target.id, label: actorLabel(target) },
            data: { mode, reason: ctx.body.reason },
            ...requestMeta(ctx),
          });
        } catch (error) {
          // No unaudited impersonation: without its record the session goes again.
          await ctx.context.internalAdapter.deleteSession(session.token);
          throw error;
        }

        const cookies = ctx.context.authCookies;
        deleteSessionCookie(ctx);
        const dontRemember = await ctx.getSignedCookie(cookies.dontRememberToken.name, ctx.context.secret);
        await ctx.setSignedCookie(ctx.context.createAuthCookie(ADMIN_SESSION_COOKIE).name, `${current.session.token}:${dontRemember ?? ""}`, ctx.context.secret, {
          ...cookies.sessionToken.attributes,
          maxAge: ctx.context.sessionConfig.expiresIn,
        });
        const full = await ctx.context.internalAdapter.findSession(session.token);
        if (!full) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not start the session." });
        await setSessionCookie(ctx, full, true);
        if (sendEmail && appUrl) {
          try {
            await sendEmail(impersonationStartedEmail(appUrl, { member: target, admin: actor, mode, reason: ctx.body.reason, start: startedAt, end: endsAt }));
          } catch (error) {
            logger.warn("impersonation.email_failed", { targetId: target.id, ...errorSummary(error) });
          }
        }
        return ctx.json({ userId: target.id, mode, endsAt: endsAt.toISOString() });
      }),

      stopImpersonation: createAuthEndpoint("/impersonation/stop", { method: "POST", requireHeaders: true }, async (ctx) => {
        const cookies = ctx.context.authCookies;
        const adminCookie = ctx.context.createAuthCookie(ADMIN_SESSION_COOKIE);
        const [token, saved] = await Promise.all([
          ctx.getSignedCookie(cookies.sessionToken.name, ctx.context.secret),
          ctx.getSignedCookie(adminCookie.name, ctx.context.secret),
        ]);
        const current = token ? await ctx.context.internalAdapter.findSession(token) : null;
        const impersonatedBy = (current?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy ?? null;
        if (!impersonatedBy && !saved) throw new APIError("BAD_REQUEST", { message: "You are not signed in as another member.", code: "NOT_IMPERSONATING" });

        if (current && impersonatedBy) {
          await ctx.context.internalAdapter.deleteSession(current.session.token);
          const admin = await person(db, impersonatedBy);
          await recordAuditSafely(db, {
            action: "impersonation.stopped",
            actor: { id: impersonatedBy, label: admin ? actorLabel(admin) : null },
            target: { type: "user", id: current.user.id, label: actorLabel(current.user) },
            data: { reason: "stopped" },
            ...requestMeta(ctx),
          });
        }

        // The admin's own session comes back if it is still valid and is theirs.
        const [adminToken, dontRemember] = saved ? saved.split(":") : [];
        const adminSession = adminToken ? await ctx.context.internalAdapter.findSession(adminToken) : null;
        const restore = adminSession && adminSession.session.expiresAt.getTime() > now() && (!impersonatedBy || adminSession.user.id === impersonatedBy) ? adminSession : null;
        if (restore) await setSessionCookie(ctx, restore, Boolean(dontRemember));
        else deleteSessionCookie(ctx);
        expireCookie(ctx, adminCookie);
        return ctx.json({ restored: Boolean(restore), userId: current?.user.id ?? null });
      }),
    },
    hooks: {
      before: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === "/get-session" || ctx.path === "/impersonation/stop") return;
            const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
            if (!token) return;
            const found = await ctx.context.internalAdapter.findSession(token);
            const impersonatedBy = (found?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy;
            if (!found || !impersonatedBy) return;
            if (ctx.path === "/sign-out") {
              const admin = await person(db, impersonatedBy);
              await recordAuditSafely(db, {
                action: "impersonation.stopped",
                actor: { id: impersonatedBy, label: admin ? actorLabel(admin) : null },
                target: { type: "user", id: found.user.id, label: actorLabel(found.user) },
                data: { reason: "signed_out" },
                ...requestMeta(ctx),
              });
              return;
            }
            const status = impersonationStatus(found as Parameters<typeof impersonationStatus>[0], now());
            const verdict = authEndpointVerdict(ctx.path, status.kind === "active" && status.write);
            if (verdict === "allow") {
              if (status.kind === "active" && status.write) {
                await recordAudit(db, {
                  action: "impersonation.write",
                  actor: { id: found.user.id, label: actorLabel(found.user), impersonatorId: impersonatedBy },
                  target: { type: "user", id: found.user.id, label: actorLabel(found.user) },
                  data: { endpoint: ctx.path },
                  ...requestMeta(ctx),
                });
              }
              return;
            }
            throw new APIError("FORBIDDEN", REFUSALS[verdict]);
          }),
        },
      ],
      after: [
        {
          // Signing out while signed in as a member signs the admin out too: their waiting session ends.
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            const adminCookie = ctx.context.createAuthCookie(ADMIN_SESSION_COOKIE);
            const saved = await ctx.getSignedCookie(adminCookie.name, ctx.context.secret);
            if (!saved) return;
            const [adminToken] = saved.split(":");
            if (adminToken) await ctx.context.internalAdapter.deleteSession(adminToken);
            expireCookie(ctx, adminCookie);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
