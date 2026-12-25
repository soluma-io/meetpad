import { Body, Button, Container, Head, Heading, Hr, Html, Img, Link, Preview, render, Text } from "@react-email/components";
import type { CSSProperties, ReactElement } from "react";
import { reasonFor, titleFor } from "@/features/bookings/server/wording";
import { DEFAULT_EMAIL_BRANDING, type EmailBranding } from "@/features/instance/email-branding";
import { bookingUpdateText } from "@/lib/email/booking-update";
import type { CalendarPart } from "@/lib/email/transport";
import { formatDateLong, formatDateTimeRange, formatTime, timeZoneLabel } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { matchLocale } from "@/lib/i18n/resolve";
import { translator, yesNo } from "@/lib/i18n/translator";
import type { EmailContent } from "@/lib/jobs/queues";
import { formatMoney } from "@/lib/payments/money";

/**
 * Transactional email templates. Rendered by the worker from a template name + props, so job
 * payloads stay small and never contain rendered HTML.
 */

export type EmailTemplateInput = EmailContent;

export type RenderedEmail = { subject: string; html: string; text: string; calendar?: CalendarPart; headers?: Record<string, string> };

/** The header that names the booking an email is about (INT-019), for mail clients and their add-ons. */
export const BOOKING_HEADER = "X-Meetpad-Booking";
/** The same header under the project's original name; deprecated, still sent for existing add-ons. */
export const LEGACY_BOOKING_HEADER = "X-OpenCalendar-Booking";
const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function headersFor(input: EmailTemplateInput): Record<string, string> | undefined {
  const uid = (input.props as { bookingUid?: unknown }).bookingUid;
  return typeof uid === "string" && UID_RE.test(uid) ? { [BOOKING_HEADER]: uid, [LEGACY_BOOKING_HEADER]: uid } : undefined;
}

type T = ReturnType<typeof translator>;

/**
 * Every paragraph and heading: a word longer than the line (a link pasted into a workflow's text, a
 * meeting address, a long name) breaks where it must instead of pushing the mail wider than a phone.
 * Ordinary words still wrap between words. overflow-wrap for newer mail apps, word-break for the rest.
 */
const wrap: CSSProperties = { overflowWrap: "anywhere", wordBreak: "break-word" };

const styles = {
  body: { backgroundColor: "#f6f7f9", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif" },
  container: { backgroundColor: "#ffffff", borderRadius: 8, margin: "32px auto", maxWidth: 480, padding: 32 },
  heading: { fontSize: 20, margin: "0 0 16px", ...wrap },
  text: { color: "#334155", fontSize: 14, lineHeight: "22px", ...wrap },
  muted: { color: "#64748b", fontSize: 12, lineHeight: "18px", ...wrap },
  code: { color: "#0f172a", fontSize: 28, fontWeight: 600, letterSpacing: "6px", lineHeight: "36px", ...wrap },
  logo: { height: 32, margin: "0 0 20px", width: "auto" },
  mark: { height: 32, margin: "0 0 20px", width: 32 },
  /**
   * An address written out in full: it may break between any two characters, so a long token wraps on a
   * phone instead of running off the screen. It stays one link, copied whole (no break characters in it).
   * Most mail apps read word-break, newer ones overflow-wrap; -ms-word-break is for older Microsoft ones.
   */
  address: { wordBreak: "break-all", overflowWrap: "anywhere", msWordBreak: "break-all" } as CSSProperties,
};

/** "Or paste this link into your browser: <the address>", the address a link of its own that wraps. */
function PasteLink({ t, url }: { t: T; url: string }) {
  return (
    <Text style={styles.muted}>
      {t.rich("common.pasteLink", {
        url,
        link: (chunks) => (
          <Link href={url} style={styles.address}>
            {chunks}
          </Link>
        ),
      })}
    </Text>
  );
}

/** Call-to-action button in the instance's email button color (ADM-011). */
const buttonStyle = (b: EmailBranding): CSSProperties => ({
  backgroundColor: b.buttonColor,
  borderRadius: 6,
  color: b.buttonTextColor,
  fontSize: 14,
  padding: "10px 18px",
});

function Layout(props: { branding: EmailBranding; locale: Locale; preview: string; heading: string; footer: string; children: React.ReactNode }) {
  return (
    <Html lang={props.locale}>
      <Head />
      <Preview>{props.preview}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          {/* The operator's raster logo; without any logo of theirs, MeetPad's mark (most mail clients show no SVG). */}
          {props.branding.logoUrl ? (
            <Img src={props.branding.logoUrl} alt={props.branding.appName} style={styles.logo} />
          ) : props.branding.markUrl ? (
            <Img src={props.branding.markUrl} alt={props.branding.appName} width={32} height={32} style={styles.mark} />
          ) : null}
          <Heading style={styles.heading}>{props.heading}</Heading>
          {props.children}
          <Hr />
          <Text style={styles.muted}>{props.footer}</Text>
        </Container>
      </Body>
    </Html>
  );
}

function ActionEmail(props: { branding: EmailBranding; t: T; locale: Locale; footer: string; preview: string; heading: string; intro: string; cta: string; url: string; note: string }) {
  return (
    <Layout branding={props.branding} locale={props.locale} preview={props.preview} heading={props.heading} footer={props.footer}>
      <Text style={styles.text}>{props.intro}</Text>
      <Button href={props.url} style={buttonStyle(props.branding)}>
        {props.cta}
      </Button>
      <Text style={styles.muted}>{props.note}</Text>
      <PasteLink t={props.t} url={props.url} />
    </Layout>
  );
}

type BookingProps = Extract<EmailContent, { template: "booking-scheduled" | "booking-cancelled" | "booking-requested" | "booking-rejected" }>["props"];

function Occurrences({ props, t }: { t: T; props: { occurrences?: { start: number; end: number }[]; timeZone: string; locale: string; hour12: boolean } }) {
  if (!props.occurrences?.length) return <></>;
  return (
    <Text style={styles.text}>
      <strong>{t("common.allDates", { count: props.occurrences.length })}</strong>
      {props.occurrences.map((o) => (
        <span key={o.start}>
          <br />• {formatDateTimeRange(o.start, o.end, props)}
        </span>
      ))}
    </Text>
  );
}

function Answers({ answers, locale }: { locale: string; answers?: { label: string; value: string; checked?: boolean }[] }) {
  if (!answers?.length) return <></>;
  return (
    <Text style={styles.text}>
      {answers.map((a, i) => (
        <span key={a.label}>
          {i > 0 ? <br /> : null}
          <strong>{a.label}:</strong> {a.checked === undefined ? a.value : yesNo(locale, a.checked)}
        </span>
      ))}
    </Text>
  );
}

/** The booking facts every booking email lists. */
type BookingSummary = Pick<BookingProps, "audience" | "title" | "start" | "end" | "timeZone" | "locale" | "hour12" | "hostName" | "attendeeName" | "attendeeEmail" | "location">;

/** `payment`: what the booker paid (PAY-005), listed with the facts. */
function BookingDetails({ props, t, payment }: { t: T; props: BookingSummary; payment?: { amount: number; currency: string } }) {
  const when = formatDateTimeRange(props.start, props.end, props);
  const other = props.audience === "attendee" ? props.hostName : `${props.attendeeName} (${props.attendeeEmail})`;
  return (
    <>
      <Text style={styles.text}>
        <strong>{t("label.what")}</strong> {props.title}
        <br />
        <strong>{t("label.when")}</strong> {when}
        <br />
        <strong>{t("label.timeZone")}</strong> {timeZoneLabel(props.timeZone, props.start, props.locale)}
        <br />
        <strong>{props.audience === "attendee" ? t("label.host") : t("label.invitee")}</strong> {other}
        {props.location ? (
          <>
            <br />
            <strong>{t("label.where")}</strong> {props.location}
          </>
        ) : null}
        {payment ? (
          <>
            <br />
            <strong>{t("label.paid")}</strong> {formatMoney(payment.amount, payment.currency, props.locale)}
          </>
        ) : null}
      </Text>
    </>
  );
}

/** PAY-004: what goes back to the booker of a cancelled paid booking. */
function refundLine(refund: { refunded: number; currency: string }, audience: "attendee" | "host", locale: string, t: T): string {
  const amount = formatMoney(refund.refunded, refund.currency, locale);
  if (audience === "host") return refund.refunded > 0 ? t("cancelled.refundHost", { amount }) : t("cancelled.noRefundHost");
  return refund.refunded > 0 ? t("cancelled.refund", { amount }) : t("cancelled.noRefund");
}

/**
 * The name of a calendar connection that stopped working. A sign-in calendar's or a feed's is worded
 * here, in the reader's language, and already says what it is ("Acme ID calendar"), so `named`
 * picks the sentences that don't add "calendar" or "account" after it. A brand keeps its own name.
 * A sign-in mail from an older sender has `signInWith` but no `providerKind`: that names it too.
 */
function connectionName(t: T, p: { provider: string; providerKind?: "signIn" | "feed"; signInWith?: string }): { provider: string; named: boolean } {
  const kind = p.providerKind ?? (p.signInWith ? "signIn" : undefined);
  if (kind === "feed") return { provider: t("calendarName.feed"), named: true };
  if (kind === "signIn") return { provider: p.signInWith ? t("calendarName.signIn", { name: p.signInWith }) : t("calendarName.signInUnnamed"), named: true };
  return { provider: p.provider, named: false };
}

type Worded = { title: string; reason?: string; wording?: BookingProps["wording"] };

/**
 * The app's own title and cancel reason in the language the mail is written in, from `wording`; a
 * mail without it (an older sender, a person's own words) keeps `title` and `reason` as they came.
 */
function worded<P extends Worded>(p: P, locale: Locale): P {
  const w = p.wording;
  if (!w) return p;
  return {
    ...p,
    ...(w.title && { title: titleFor({ title: p.title, wording: w }, locale) }),
    ...(w.reason && { reason: reasonFor({ wording: w, cancellationReason: p.reason ?? null, cancelledBy: null }, locale) ?? p.reason }),
  };
}

function build(input: EmailTemplateInput, b: EmailBranding, locale: Locale): { subject: string; element: ReactElement; calendar?: CalendarPart } {
  const button = buttonStyle(b);
  const t = translator(locale, "email");
  const ACCOUNT_FOOTER = b.customFooter ?? t("footer.account", { appName: b.appName });
  const BOOKING_FOOTER = b.customFooter ?? t("footer.booking", { appName: b.appName });
  const action = { branding: b, t, locale, footer: ACCOUNT_FOOTER };
  switch (input.template) {
    case "verify-email":
      return {
        subject: t("verifyEmail.subject"),
        element: (
          <ActionEmail
            {...action}
            preview={t("verifyEmail.preview", { appName: b.appName })}
            heading={t("verifyEmail.heading", { name: input.props.name })}
            intro={t("verifyEmail.intro")}
            cta={t("verifyEmail.cta")}
            url={input.props.url}
            note={t("verifyEmail.note")}
          />
        ),
      };
    case "reset-password":
      return {
        subject: t("resetPassword.subject"),
        element: (
          <ActionEmail
            {...action}
            preview={t("resetPassword.preview", { appName: b.appName })}
            heading={t("resetPassword.heading", { name: input.props.name })}
            intro={t("resetPassword.intro")}
            cta={t("resetPassword.cta")}
            url={input.props.url}
            note={t("resetPassword.note")}
          />
        ),
      };
    case "booking-scheduled": {
      const p = worded(input.props, locale);
      const verb = p.rescheduled ? t("verb.rescheduled") : p.reassigned ? t("verb.updated") : t("verb.confirmed");
      const subject = `${verb}: ${p.title} — ${formatDateTimeRange(p.start, p.end, p)}`;
      const heading = p.rescheduled
        ? t("scheduled.headingRescheduled")
        : p.reassigned
          ? t("scheduled.headingReassigned", { host: p.hostName })
          : p.accepted
            ? t("scheduled.headingAccepted")
            : p.occurrences?.length
              ? t("scheduled.headingRecurring")
              : t("scheduled.heading");
      return {
        subject,
        calendar: p.ics,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={heading} footer={BOOKING_FOOTER}>
            <BookingDetails t={t} props={p} payment={p.payment} />
            <Occurrences t={t} props={p} />
            <Answers answers={p.answers} locale={locale} />
            {p.notes ? <Text style={styles.text}>{t("common.notes", { notes: p.notes })}</Text> : <></>}
            <Button href={p.manageUrl} style={button}>
              {p.audience === "attendee" ? t("scheduled.ctaAttendee") : t("scheduled.ctaHost", { appName: b.appName })}
            </Button>
            {p.ics ? <Text style={styles.muted}>{t("scheduled.calendarAttached")}</Text> : <></>}
          </Layout>
        ),
      };
    }
    case "booking-cancelled": {
      const p = worded(input.props, locale);
      const subject = `${t("verb.cancelled")}: ${p.title} — ${formatDateTimeRange(p.start, p.end, p)}`;
      const by = p.cancelledBy === "host" ? p.hostName : p.cancelledBy === "attendee" ? p.attendeeName : b.appName;
      return {
        subject,
        calendar: p.ics,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={t("cancelled.heading")} footer={BOOKING_FOOTER}>
            <BookingDetails t={t} props={p} />
            <Text style={styles.text}>{p.handedOverTo ? t("reassigned.handedOverTo", { name: p.handedOverTo }) : p.reason ? t("cancelled.byWithReason", { by, reason: p.reason }) : t("cancelled.by", { by })}</Text>
            {p.refund ? <Text style={styles.text}>{refundLine(p.refund, p.audience, p.locale, t)}</Text> : <></>}
            {p.rebookUrl ? (
              <Button href={p.rebookUrl} style={button}>
                {t("cancelled.cta")}
              </Button>
            ) : (
              <></>
            )}
          </Layout>
        ),
      };
    }
    case "booking-requested": {
      const p = worded(input.props, locale);
      const host = p.audience === "host";
      const subject = `${host ? t("requested.subjectHost") : t("requested.subjectAttendee")}: ${p.title} — ${formatDateTimeRange(p.start, p.end, p)}`;
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={host ? t("requested.headingHost") : t("requested.headingAttendee")} footer={BOOKING_FOOTER}>
            <BookingDetails t={t} props={p} payment={p.payment} />
            <Occurrences t={t} props={p} />
            <Answers answers={p.answers} locale={locale} />
            {p.notes ? <Text style={styles.text}>{t("common.notes", { notes: p.notes })}</Text> : <></>}
            {host && p.acceptUrl && p.rejectUrl ? (
              <Text style={styles.text}>
                <Button href={p.acceptUrl} style={button}>
                  {t("requested.accept")}
                </Button>{" "}
                <Button href={p.rejectUrl} style={{ ...button, backgroundColor: "#b91c1c", color: "#ffffff" }}>
                  {t("requested.reject")}
                </Button>
              </Text>
            ) : (
              <Text style={styles.text}>{t("requested.pending", { host: p.hostName })}</Text>
            )}
            <Button href={p.manageUrl} style={button}>
              {host ? t("requested.ctaHost") : t("requested.ctaAttendee")}
            </Button>
          </Layout>
        ),
      };
    }
    case "booking-rejected": {
      const p = worded(input.props, locale);
      const subject = `${t("verb.declined")}: ${p.title} — ${formatDateTimeRange(p.start, p.end, p)}`;
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={t("rejected.heading")} footer={BOOKING_FOOTER}>
            <BookingDetails t={t} props={p} />
            <Text style={styles.text}>{p.reason ? t("rejected.textWithReason", { host: p.hostName, reason: p.reason }) : t("rejected.text", { host: p.hostName })}</Text>
            {p.refund ? <Text style={styles.text}>{refundLine(p.refund, "attendee", p.locale, t)}</Text> : <></>}
            {p.rebookUrl ? (
              <Button href={p.rebookUrl} style={button}>
                {t("rejected.cta")}
              </Button>
            ) : (
              <></>
            )}
          </Layout>
        ),
      };
    }
    case "reschedule-requested": {
      const p = worded(input.props, locale);
      const subject = t("rescheduleRequested.subject", { title: p.title });
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={t("rescheduleRequested.heading", { host: p.hostName })} footer={BOOKING_FOOTER}>
            <Text style={styles.text}>{t("rescheduleRequested.intro", { host: p.hostName })}</Text>
            {p.message ? <Text style={styles.text}>{t("rescheduleRequested.message", { host: p.hostName, message: p.message })}</Text> : <></>}
            <BookingDetails t={t} props={p} />
            <Button href={p.rescheduleUrl} style={button}>
              {t("rescheduleRequested.cta")}
            </Button>
            <Text style={styles.muted}>
              {t("rescheduleRequested.help")} <a href={p.manageUrl}>{t("rescheduleRequested.helpLink")}</a>
            </Text>
          </Layout>
        ),
      };
    }
    case "workflow": {
      const p = input.props;
      // A booking-changed mail is worded here, in the reader's language; any other carries its own words.
      const { subject, body } = p.update ? bookingUpdateText(t, worded(p.update, locale), { locale: p.locale ?? locale, invitation: Boolean(p.ics) }) : p;
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={subject} footer={BOOKING_FOOTER}>
            {/* A blank line starts a paragraph; a single line break is a <br>, which the plain-text part keeps too. */}
            {body
              .replace(/\r\n?/g, "\n")
              .replace(/\n+$/, "")
              .split(/\n{2,}/)
              .map((para, i) => (
                <Text key={i} style={styles.text}>
                  {para.split("\n").map((line, j) => (
                    <span key={j}>
                      {j > 0 ? <br /> : null}
                      {line}
                    </span>
                  ))}
                </Text>
              ))}
            {p.bookingUrl ? (
              <Button href={p.bookingUrl} style={button}>
                {t("workflow.cta")}
              </Button>
            ) : p.responsesUrl ? (
              <Button href={p.responsesUrl} style={button}>
                {t("workflow.ctaResponses")}
              </Button>
            ) : p.eventTypeUrl ? (
              <Button href={p.eventTypeUrl} style={button}>
                {t("workflow.ctaEventType")}
              </Button>
            ) : (
              <></>
            )}
          </Layout>
        ),
      };
    }
    case "event-type-renamed": {
      // About the member's own event type, so the app's footer for its own users, not the one sent for a host.
      const { oldSlug, newSlug, url } = input.props;
      const subject = t("eventTypeRenamed.subject", { oldSlug });
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={subject} footer={ACCOUNT_FOOTER}>
            <Text style={styles.text}>{t("eventTypeRenamed.body", { oldSlug, newSlug })}</Text>
            <Button href={url} style={button}>
              {t("workflow.ctaEventType")}
            </Button>
          </Layout>
        ),
      };
    }
    case "integration-error": {
      const { account, signInWith } = input.props;
      const { provider, named } = connectionName(t, input.props);
      return {
        subject: signInWith ? t("integrationError.subjectSignIn", { provider }) : t("integrationError.subject", { provider }),
        element: (
          <ActionEmail
            {...action}
            preview={t("integrationError.preview", { provider })}
            heading={t("integrationError.heading", { name: input.props.name })}
            intro={
              signInWith
                ? t(named ? "integrationError.introSignInCalendar" : "integrationError.introSignIn", { appName: b.appName, provider, account, signInWith })
                : t(named ? "integrationError.introCalendar" : "integrationError.intro", { appName: b.appName, provider, account })
            }
            cta={t("integrationError.cta")}
            url={input.props.url}
            note={t("integrationError.note")}
          />
        ),
      };
    }
    case "calendar-unreadable": {
      const { account } = input.props;
      const { provider, named } = connectionName(t, input.props);
      return {
        subject: t("calendarUnreadable.subject", { provider }),
        element: (
          <ActionEmail
            {...action}
            preview={t("calendarUnreadable.preview", { provider })}
            heading={t("calendarUnreadable.heading", { name: input.props.name })}
            intro={t(named ? "calendarUnreadable.introCalendar" : "calendarUnreadable.intro", { appName: b.appName, provider, account })}
            cta={t("calendarUnreadable.cta")}
            url={input.props.url}
            note={t("calendarUnreadable.note")}
          />
        ),
      };
    }
    case "team-invitation": {
      const { inviterName: inviter, teamName: team, signInWith } = input.props;
      const role = { member: t("teamInvitation.roleMember"), admin: t("teamInvitation.roleAdmin"), owner: t("teamInvitation.roleOwner") }[input.props.role];
      return {
        subject: t("teamInvitation.subject", { inviter, team, appName: b.appName }),
        element: (
          <ActionEmail
            {...action}
            preview={t("teamInvitation.preview", { team })}
            heading={t("teamInvitation.heading", { team })}
            intro={signInWith ? t("teamInvitation.introSignIn", { inviter, team, role, signInWith }) : t("teamInvitation.introLink", { inviter, team, role })}
            cta={t("teamInvitation.cta")}
            url={input.props.url}
            note={t("teamInvitation.note")}
          />
        ),
      };
    }
    case "instance-invitation": {
      const { inviterName: inviter, signInWith } = input.props;
      const role = input.props.role === "admin" ? t("instanceInvitation.roleAdmin") : t("instanceInvitation.roleMember");
      return {
        subject: t("instanceInvitation.subject", { inviter, appName: b.appName }),
        element: (
          <ActionEmail
            {...action}
            preview={t("instanceInvitation.preview", { appName: b.appName })}
            heading={t("instanceInvitation.heading", { appName: b.appName })}
            intro={
              signInWith
                ? t("instanceInvitation.introSignIn", { inviter, appName: b.appName, role, signInWith })
                : t("instanceInvitation.introLink", { inviter, appName: b.appName, role })
            }
            cta={t("instanceInvitation.cta")}
            url={input.props.url}
            note={t("instanceInvitation.note")}
          />
        ),
      };
    }
    case "hosted-lifecycle": {
      // ADR-0024: about the recipient's own organization, so no ignore-me footer.
      const p = input.props;
      const date = p.date === undefined ? "" : formatDateLong(p.date, { locale, timeZone: p.timeZone, hour12: false });
      const values = { appName: b.appName, organization: p.organizationName, date, host: new URL(p.url).host };
      const text = (key: "subject" | "heading" | "intro" | "cta" | "note") => t(`hosted.${p.stage}.${key}`, values);
      return {
        subject: text("subject"),
        element: (
          <ActionEmail
            {...action}
            footer={b.customFooter ?? t("hosted.footer", values)}
            preview={text("subject")}
            heading={text("heading")}
            intro={p.stage === "ended" && p.date === undefined ? t("hosted.ended.introKept", values) : text("intro")}
            cta={text("cta")}
            url={p.url}
            note={text("note")}
          />
        ),
      };
    }
    case "signup-code": {
      const { code, url } = input.props;
      return {
        subject: t("signupCode.subject", { code, appName: b.appName }),
        element: (
          <Layout branding={b} locale={locale} preview={t("signupCode.preview", { appName: b.appName })} heading={t("signupCode.heading")} footer={ACCOUNT_FOOTER}>
            <Text style={styles.text}>{t("signupCode.intro", { host: new URL(url).host })}</Text>
            <Text style={styles.code}>{code}</Text>
            <Text style={styles.muted}>{t("signupCode.note")}</Text>
          </Layout>
        ),
      };
    }
    case "sign-in-places": {
      const { organizations, signupUrl } = input.props;
      const found = organizations.length > 0;
      const subject = t("signInPlaces.subject", { appName: b.appName });
      return {
        subject,
        element: (
          <Layout branding={b} locale={locale} preview={subject} heading={t("signInPlaces.heading")} footer={ACCOUNT_FOOTER}>
            <Text style={styles.text}>{found ? t("signInPlaces.intro", { count: organizations.length }) : t("signInPlaces.none", { appName: b.appName })}</Text>
            {organizations.map(({ name, url }) => (
              <Text key={url} style={styles.text}>
                <strong>{name}</strong>
                <br />
                <Link href={url} style={styles.address}>
                  {url}
                </Link>
              </Text>
            ))}
            {!found && (
              <Button href={signupUrl} style={buttonStyle(b)}>
                {t("signInPlaces.start")}
              </Button>
            )}
          </Layout>
        ),
      };
    }
    case "impersonation-started": {
      // ADM-016: tells the member, in their own time zone; no ignore-me footer, it's about their account.
      const p = input.props;
      const prefs = { locale, timeZone: p.timeZone, hour12: p.hour12 };
      const admin = p.adminName;
      return {
        subject: t("impersonationStarted.subject", { admin, appName: b.appName }),
        element: (
          <Layout
            branding={b}
            locale={locale}
            preview={t("impersonationStarted.preview", { appName: b.appName })}
            heading={t("impersonationStarted.heading", { name: p.name })}
            footer={b.customFooter ?? t("impersonationStarted.footer", { appName: b.appName })}
          >
            <Text style={styles.text}>{t("impersonationStarted.intro", { admin, appName: b.appName })}</Text>
            <Text style={styles.text}>
              <strong>{t("impersonationStarted.started")}</strong> {`${formatDateLong(p.start, prefs)}, ${formatTime(p.start, prefs)}`}
              <br />
              <strong>{t("impersonationStarted.ends")}</strong> {t("impersonationStarted.endsAt", { time: formatTime(p.end, prefs) })}
              <br />
              <strong>{t("label.timeZone")}</strong> {timeZoneLabel(p.timeZone, p.start, locale)}
              <br />
              <strong>{t("impersonationStarted.access")}</strong> {p.mode === "write" ? t("impersonationStarted.modeWrite") : t("impersonationStarted.modeRead")}
              <br />
              <strong>{t("impersonationStarted.reason")}</strong> {p.reason}
            </Text>
            <Text style={styles.text}>{p.mode === "write" ? t("impersonationStarted.whatWrite") : t("impersonationStarted.whatRead")}</Text>
            <Button href={p.url} style={button}>
              {t("impersonationStarted.cta")}
            </Button>
            <Text style={styles.muted}>{t("impersonationStarted.note")}</Text>
            <PasteLink t={t} url={p.url} />
          </Layout>
        ),
      };
    }
    case "magic-link":
      return {
        subject: t("magicLink.subject"),
        element: (
          <ActionEmail
            {...action}
            preview={t("magicLink.preview", { appName: b.appName })}
            heading={t("magicLink.heading", { appName: b.appName })}
            intro={t("magicLink.intro")}
            cta={t("magicLink.cta")}
            url={input.props.url}
            note={t("magicLink.note")}
          />
        ),
      };
  }
}

/** The message language: the booking's own locale tag wins (the booker's choice), then the caller's, then English. */
function messageLocale(input: EmailTemplateInput, fallback: Locale | undefined): Locale {
  return matchLocale((input.props as { locale?: string }).locale) ?? matchLocale(fallback) ?? "en";
}

export async function renderEmail(input: EmailTemplateInput, branding: EmailBranding = DEFAULT_EMAIL_BRANDING, options: { locale?: Locale } = {}): Promise<RenderedEmail> {
  const { subject, element, calendar } = build(input, branding, messageLocale(input, options.locale));
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
  const headers = headersFor(input);
  return { subject, html, text, ...(calendar && { calendar }), ...(headers && { headers }) };
}
