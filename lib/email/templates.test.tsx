import { describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_BRANDING } from "@/features/instance/email-branding";
import { emailContent, type EmailContent } from "@/lib/jobs/queues";
import { renderEmail } from "./templates";

describe("renderEmail", () => {
  it("renders the verification email with the link in html and text", async () => {
    const email = await renderEmail({
      template: "verify-email",
      props: { name: "Ada", url: "https://cal.example.com/api/auth/verify-email?token=abc" },
    });
    expect(email.subject).toMatch(/verify/i);
    expect(email.html).toContain("https://cal.example.com/api/auth/verify-email?token=abc");
    expect(email.text).toContain("https://cal.example.com/api/auth/verify-email?token=abc");
    expect(email.html).toContain("Ada");
  });

  it("renders the reset-password email and states the expiry", async () => {
    const email = await renderEmail({
      template: "reset-password",
      props: { name: "Ada", url: "https://x.test/reset?token=1" },
    });
    expect(email.subject).toMatch(/reset/i);
    expect(email.text).toMatch(/60 minutes/);
  });

  it("renders the magic-link email and states the expiry", async () => {
    const email = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } });
    expect(email.subject).toMatch(/sign in/i);
    expect(email.text).toMatch(/15 minutes/);
  });

  it("tells invitees how to join: an email link, or the identity provider with OIDC_ONLY (TEAM-002, AUTH-007)", async () => {
    const props = { inviterName: "Ada", teamName: "Sales", role: "member" as const, url: "https://x.test/teams" };
    const byLink = await renderEmail({ template: "team-invitation", props });
    expect(byLink.text).toContain("Email me a sign-in link");
    const bySso = await renderEmail({ template: "team-invitation", props: { ...props, signInWith: "Acme ID" } });
    expect(bySso.text).toContain("Sign in with Acme ID, using this email address");
    expect(bySso.text).not.toContain("Email me a sign-in link");
  });

  it("renders the integration-error email with a reconnect link", async () => {
    const email = await renderEmail({
      template: "integration-error",
      props: { name: "Ada", provider: "Google Calendar", account: "ada@gmail.com", url: "https://x.test/calendars" },
    });
    expect(email.subject).toMatch(/Reconnect Google Calendar/);
    expect(email.text).toContain("ada@gmail.com");
    expect(email.text).toContain("https://x.test/calendars");
    expect(email.text).not.toContain("Signing in");
  });

  it("says that signing in again reconnects calendars from the sign-in provider (INT-017)", async () => {
    const email = await renderEmail({
      template: "integration-error",
      props: { name: "Ada", provider: "Acme ID calendar", account: "ada@acme.test", url: "https://x.test/calendars", signInWith: "Acme ID" },
    });
    expect(email.subject).toBe("Sign in again to reconnect Acme ID calendar");
    expect(email.text).toContain("with Acme ID again reconnects it");
  });

  it("says a calendar that cannot be read blocks the person's times, without telling them to reconnect first (INT-012)", async () => {
    const email = await renderEmail({
      template: "calendar-unreadable",
      props: { name: "Ada", provider: "Acme ID calendar", account: "ada@acme.test", url: "https://x.test/availability/calendars" },
    });
    expect(email.subject).toBe("Acme ID calendar can’t be read: your times there count as busy");
    expect(email.text).toContain("ada@acme.test");
    expect(email.text).toContain("show you as busy");
    expect(email.text).toContain("https://x.test/availability/calendars");
    const de = await renderEmail(
      { template: "calendar-unreadable", props: { name: "Ada", provider: "Acme ID calendar", account: "ada@acme.test", url: "https://x.test/availability/calendars" } },
      undefined,
      { locale: "de" },
    );
    expect(de.subject).toContain("kann nicht gelesen werden");
  });

  describe("a sign-in calendar's or a feed's name in the reader's language", () => {
    const base = { name: "Ada", url: "https://x.test/availability/calendars" };
    // `provider` stays the English name: a worker that doesn't know `providerKind` drops it and words the mail with that.
    const signIn = { ...base, provider: "Acme ID calendar", account: "ada@acme.test", providerKind: "signIn" as const, signInWith: "Acme ID" };
    const unnamed = { ...base, provider: "Single sign-on calendar", account: "ada@acme.test", providerKind: "signIn" as const };
    const feed = { ...base, provider: "ICS feed (read-only)", account: "example.org · abcdef12", providerKind: "feed" as const };
    const de = (email: EmailContent) => renderEmail(email, undefined, { locale: "de" });

    it("the queue keeps the kind and the sign-in name for both mails", () => {
      for (const template of ["integration-error", "calendar-unreadable"] as const) {
        expect(emailContent.parse({ template, props: signIn }).props).toMatchObject({ providerKind: "signIn", signInWith: "Acme ID" });
        expect(emailContent.parse({ template, props: feed }).props).toMatchObject({ providerKind: "feed" });
      }
    });

    it("integration-error in German, for each kind", async () => {
      const a = await de({ template: "integration-error", props: signIn });
      expect(a.subject).toBe("Erneut anmelden, um Acme ID-Kalender wieder zu verbinden");
      expect(a.text).toContain("MeetPad kann nicht mehr auf Ihren Acme ID-Kalender (ada@acme.test) zugreifen. Bis Sie ihn erneut verbinden,");
      expect(a.text).toContain("Wenn Sie sich erneut mit Acme ID bei MeetPad anmelden, wird er wieder verbunden.");
      const b = await de({ template: "integration-error", props: unnamed });
      expect(b.subject).toBe("Single-Sign-On-Kalender erneut verbinden, damit Ihr Kalender synchron bleibt");
      expect(b.text).toContain("MeetPad kann nicht mehr auf Ihren Single-Sign-On-Kalender (ada@acme.test) zugreifen.");
      const c = await de({ template: "integration-error", props: feed });
      expect(c.subject).toBe("ICS-Feed erneut verbinden, damit Ihr Kalender synchron bleibt");
      expect(c.text).toContain("MeetPad kann nicht mehr auf Ihren ICS-Feed (example.org · abcdef12) zugreifen.");
      for (const { subject, text } of [a, b, c]) expect(`${subject}\n${text}`).not.toMatch(/\bcalendar\b|Single sign-on|read-only|-Konto/);
    });

    it("calendar-unreadable in German, for each kind", async () => {
      const a = await de({ template: "calendar-unreadable", props: signIn });
      expect(a.subject).toBe("Acme ID-Kalender kann nicht gelesen werden: Ihre Zeiten dort gelten als belegt");
      expect(a.text).toContain("MeetPad kann Ihren Acme ID-Kalender (ada@acme.test) seit einiger Zeit nicht lesen.");
      const b = await de({ template: "calendar-unreadable", props: unnamed });
      expect(b.subject).toBe("Single-Sign-On-Kalender kann nicht gelesen werden: Ihre Zeiten dort gelten als belegt");
      expect(b.text).toContain("MeetPad kann Ihren Single-Sign-On-Kalender (ada@acme.test) seit einiger Zeit nicht lesen.");
      const c = await de({ template: "calendar-unreadable", props: feed });
      expect(c.subject).toBe("ICS-Feed kann nicht gelesen werden: Ihre Zeiten dort gelten als belegt");
      expect(c.text).toContain("MeetPad kann Ihren ICS-Feed (example.org · abcdef12) seit einiger Zeit nicht lesen.");
      for (const { subject, text } of [a, b, c]) expect(`${subject}\n${text}`).not.toMatch(/\bcalendar\b|Single sign-on|read-only|Kalender-Kalender/);
    });

    it("in English the name isn't followed by a second 'calendar' or 'account'", async () => {
      const a = await renderEmail({ template: "calendar-unreadable", props: signIn });
      expect(a.text).toContain("MeetPad hasn’t been able to read your Acme ID calendar (ada@acme.test) for a while.");
      const b = await renderEmail({ template: "calendar-unreadable", props: feed });
      expect(b.subject).toBe("ICS feed can’t be read: your times there count as busy");
      expect(b.text).toContain("MeetPad hasn’t been able to read your ICS feed (example.org · abcdef12) for a while.");
      const c = await renderEmail({ template: "integration-error", props: signIn });
      expect(c.text).toContain("MeetPad can no longer access your Acme ID calendar (ada@acme.test). Until you reconnect it,");
      const d = await renderEmail({ template: "integration-error", props: unnamed });
      expect(d.subject).toBe("Reconnect Single sign-on calendar to keep your calendar in sync");
    });

    it("a brand keeps its name, and a mail without the kind (from an older sender) still reads", async () => {
      const google = { ...base, provider: "Google Calendar", account: "ada@gmail.com" };
      expect((await de({ template: "integration-error", props: google })).text).toContain("auf Ihr Google Calendar-Konto (ada@gmail.com) zugreifen");
      expect((await de({ template: "calendar-unreadable", props: google })).text).toContain("kann Ihren Google Calendar-Kalender (ada@gmail.com)");
      const old = await de({ template: "calendar-unreadable", props: { ...base, provider: "ICS feed (read-only)", account: "example.org · abcdef12" } });
      expect(old.subject).toBe("ICS feed (read-only) kann nicht gelesen werden: Ihre Zeiten dort gelten als belegt");
      // An older sender's sign-in mail names its provider: that is enough to word the calendar's name.
      const { providerKind: _, ...oldSignIn } = signIn;
      expect((await de({ template: "integration-error", props: oldSignIn })).subject).toBe("Erneut anmelden, um Acme ID-Kalender wieder zu verbinden");
    });
  });

  it("escapes user-controlled names", async () => {
    const email = await renderEmail({
      template: "verify-email",
      props: { name: "<script>alert(1)</script>", url: "https://x.test" },
    });
    expect(email.html).not.toContain("<script>alert(1)</script>");
  });

  it("asks the invitee to pick a new time without calling it a cancellation (BKG-010)", async () => {
    const email = await renderEmail({
      template: "reschedule-requested",
      props: {
        audience: "attendee",
        title: "Intro between Ada and Grace",
        start: Date.parse("2030-01-07T10:00:00Z"),
        end: Date.parse("2030-01-07T10:30:00Z"),
        timeZone: "Europe/Istanbul",
        locale: "en",
        hour12: false,
        hostName: "Ada",
        attendeeName: "Grace",
        attendeeEmail: "grace@example.com",
        message: "Something came up",
        rescheduleUrl: "https://x.test/ada/intro?reschedule=u1&token=t1",
        manageUrl: "https://x.test/booking/u1?token=t1",
      },
    });
    expect(email.subject).toBe("Please pick a new time: Intro between Ada and Grace");
    expect(email.text).toContain("Ada asked you to pick a new time".toUpperCase());
    expect(email.text).toContain("stays booked for this time until you pick a new one");
    expect(email.text).toContain("Message from Ada: Something came up");
    expect(email.html).toContain('href="https://x.test/ada/intro?reschedule=u1&amp;token=t1"');
    expect(email.html).toContain("https://x.test/booking/u1?token=t1");
    expect(email.text).toContain("13:00"); // 10:00 UTC in Istanbul
    expect(email.text).not.toMatch(/cancelled/i);
    expect(email.calendar).toBeUndefined();
    expect(email.headers).toBeUndefined();
  });

  it("names the booking in an X-Meetpad-Booking header, and the older X-OpenCalendar-Booking (INT-019)", async () => {
    const props = {
      audience: "host" as const,
      title: "Intro",
      start: Date.parse("2030-01-07T10:00:00Z"),
      end: Date.parse("2030-01-07T10:30:00Z"),
      timeZone: "UTC",
      locale: "en",
      hour12: false,
      hostName: "Ada",
      attendeeName: "Grace",
      attendeeEmail: "grace@example.com",
      manageUrl: "https://x.test/bookings",
    };
    const email = await renderEmail({ template: "booking-requested", props: { ...props, bookingUid: "hTq3_x-Y9" } });
    expect(email.headers).toEqual({ "X-Meetpad-Booking": "hTq3_x-Y9", "X-OpenCalendar-Booking": "hTq3_x-Y9" });
    const odd = await renderEmail({ template: "booking-requested", props: { ...props, bookingUid: "a b\r\nBcc: x" } });
    expect(odd.headers).toBeUndefined();
  });

  describe("language (NTF-008)", () => {
    const booking = {
      audience: "attendee" as const,
      title: "Beratung",
      start: Date.parse("2030-01-07T10:00:00Z"),
      end: Date.parse("2030-01-07T10:30:00Z"),
      timeZone: "Europe/Berlin",
      hour12: false,
      hostName: "Max",
      attendeeName: "Erika",
      attendeeEmail: "erika@example.com",
      manageUrl: "https://x.test/booking/u1",
      rescheduled: false,
    };

    it("words the handed-over notice in the recipient's language, and keeps an old reason", async () => {
      const props = { ...booking, audience: "host" as const, cancelledBy: "system" as const };
      const de = await renderEmail({ template: "booking-cancelled", props: { ...props, locale: "de", handedOverTo: "Max" } });
      expect(de.text).toContain("Übergeben an Max.");
      const en = await renderEmail({ template: "booking-cancelled", props: { ...props, locale: "en", handedOverTo: "Max" } });
      expect(en.text).toContain("Handed over to Max.");
      const old = await renderEmail({ template: "booking-cancelled", props: { ...props, locale: "en", reason: "Handed over to Ada." } });
      expect(old.text).toContain("Handed over to Ada.");
    });

    describe("the app's own title and cancel reason, worded in the mail's language", () => {
      const made = { kind: "between" as const, event: "Intro", host: "Ada", attendee: "Grace" };
      const parse = (input: unknown) => emailContent.parse(input);

      it("words the title of every booking mail from `wording`, in the language the mail is written in", async () => {
        const base = { ...booking, title: "Intro between Ada and Grace", wording: { title: made } };
        const scheduled = await renderEmail(parse({ template: "booking-scheduled", props: { ...base, locale: "de" } }));
        expect(scheduled.subject).toMatch(/^Bestätigt: Intro zwischen Ada und Grace — /);
        expect(scheduled.text).toContain("Was: Intro zwischen Ada und Grace");
        const requested = await renderEmail(parse({ template: "booking-requested", props: { ...base, locale: "de" } }));
        expect(requested.subject).toContain("Intro zwischen Ada und Grace");
        const rejected = await renderEmail(parse({ template: "booking-rejected", props: { ...base, locale: "de", reason: "Fully booked." } }));
        expect(rejected.subject).toMatch(/^Abgelehnt: Intro zwischen Ada und Grace/);
        expect(rejected.text).toContain("Fully booked.");
        const reschedule = await renderEmail(parse({ template: "reschedule-requested", props: { ...base, locale: "de", rescheduleUrl: "https://x.test/r", manageUrl: "https://x.test/m" } }));
        expect(reschedule.subject).toContain("Intro zwischen Ada und Grace");
        const seated = await renderEmail(parse({ template: "booking-scheduled", props: { ...base, title: "Intro with Ada", wording: { title: { kind: "with", event: "Intro", host: "Ada" } }, locale: "de" } }));
        expect(seated.subject).toMatch(/^Bestätigt: Intro mit Ada — /);
        // A language MeetPad doesn't speak: the account's or the instance's, the title too.
        const fallback = await renderEmail(parse({ template: "booking-scheduled", props: { ...base, locale: "xx" } }), undefined, { locale: "de" });
        expect(fallback.subject).toMatch(/^Bestätigt: Intro zwischen Ada und Grace — /);
      });

      it("words the app's own cancel reason; a typed one and a stored title are kept", async () => {
        const props = { ...booking, cancelledBy: "system" as const, title: "Intro between Ada and Grace", reason: "The host deleted their account." };
        const de = await renderEmail(parse({ template: "booking-cancelled", props: { ...props, locale: "de", wording: { title: made, reason: "account_deleted" } } }));
        expect(de.subject).toMatch(/^Abgesagt: Intro zwischen Ada und Grace/);
        expect(de.text).toContain("Grund: Der Gastgeber hat sein Konto gelöscht.");
        const en = await renderEmail(parse({ template: "booking-cancelled", props: { ...props, locale: "en", reason: "Der Gastgeber ist nicht mehr verfügbar.", wording: { reason: "host_removed" } } }));
        expect(en.text).toContain("Reason: The host is no longer available.");
        expect(en.subject).toMatch(/^Cancelled: Intro between Ada and Grace/);
        const typed = await renderEmail(parse({ template: "booking-cancelled", props: { ...props, locale: "de", reason: "I am ill.", wording: { title: made } } }));
        expect(typed.text).toContain("Grund: I am ill.");
      });

      it("a mail without `wording` (an older sender) reads as it was written", async () => {
        const old = await renderEmail(parse({ template: "booking-cancelled", props: { ...booking, locale: "de", cancelledBy: "system", title: "Intro between Ada and Grace", reason: "The host deleted their account." } }));
        expect(old.subject).toMatch(/^Abgesagt: Intro between Ada and Grace/);
        expect(old.text).toContain("Grund: The host deleted their account.");
      });

      it("the booking-changed mail words its title too", async () => {
        const update = { change: "location", title: "Intro between Ada and Grace", start: booking.start, end: booking.end, timeZone: "Europe/Berlin", hour12: false, wording: { title: made } };
        const mail = await renderEmail(parse({ template: "workflow", props: { subject: "Updated: Intro between Ada and Grace", body: "x", locale: "de", update } }));
        expect(mail.subject).toBe("Aktualisiert: Intro zwischen Ada und Grace");
        expect(mail.text).toContain("Intro zwischen Ada und Grace");
      });

      it("reads only `wording` it knows: an unknown field is dropped, an unknown kind or reason reads as absent", () => {
        const props = { ...booking, locale: "de", rescheduled: false };
        const wordingOf = (w: unknown) => (emailContent.parse({ template: "booking-scheduled", props: { ...props, wording: w } }).props as { wording?: unknown }).wording;
        expect(wordingOf({ title: { ...made, extra: "x" } })).toEqual({ title: made });
        expect(wordingOf({ reason: "something_else" })).toEqual({});
        expect(wordingOf({ title: { kind: "among", event: "Intro" } })).toEqual({});
        expect(wordingOf({ title: { kind: "with", event: "Intro", host: "Ada" } })).toEqual({ title: { kind: "with", event: "Intro", host: "Ada" } });
      });
    });

    it("renders a booking in the booker's locale, dates included", async () => {
      const de = await renderEmail({ template: "booking-scheduled", props: { ...booking, locale: "de-DE" } });
      expect(de.subject).toMatch(/^Bestätigt: Beratung — /);
      expect(de.subject).toMatch(/Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag/);
      expect(de.text).toContain("Zeitzone:");
      expect(de.html).toContain('lang="de"');
      const en = await renderEmail({ template: "booking-scheduled", props: { ...booking, locale: "en-US" } });
      expect(en.subject).toMatch(/^Confirmed: Beratung — /);
      expect(en.html).toContain('lang="en"');
    });

    it("lists what was paid on a confirmation and a request (PAY-005)", async () => {
      const payment = { amount: 5000, currency: "EUR" };
      const en = await renderEmail({ template: "booking-scheduled", props: { ...booking, locale: "en", payment } });
      expect(en.text).toContain("Paid: €50.00");
      const de = await renderEmail({ template: "booking-requested", props: { ...booking, audience: "host", locale: "de", payment } });
      expect(de.text.replace(/\s/g, " ")).toContain("Bezahlt: 50,00 €");
      const free = await renderEmail({ template: "booking-scheduled", props: { ...booking, locale: "en" } });
      expect(free.text).not.toContain("Paid:");
    });

    it("says what goes back on a cancelled paid booking, to the booker and the host (PAY-004)", async () => {
      const props = { ...booking, cancelledBy: "attendee" as const, locale: "en" };
      const refunded = { amount: 5000, refunded: 2500, currency: "EUR" };
      const none = { ...refunded, refunded: 0 };
      const render = (audience: "attendee" | "host", refund: typeof refunded) =>
        renderEmail({ template: "booking-cancelled", props: { ...props, audience, refund } }).then((e) => e.text);
      expect(await render("attendee", refunded)).toContain("Refund: €25.00 is on its way to your original payment method.");
      expect(await render("attendee", none)).toContain("No refund under the host’s cancellation policy.");
      expect(await render("host", refunded)).toContain("Refund to the booker: €25.00");
      expect(await render("host", none)).toContain("No refund");
      expect(await render("host", none)).not.toContain("Refund to the booker");
      const de = await renderEmail({ template: "booking-cancelled", props: { ...props, locale: "de", refund: none } });
      expect(de.text).toContain("Nach den Stornobedingungen des Gastgebers erfolgt keine Erstattung.");
      const free = await renderEmail({ template: "booking-cancelled", props });
      expect(free.text).not.toContain("Refund");
    });

    it("uses options.locale when the props carry none, and English for an unknown one", async () => {
      const props = { name: "Ada", url: "https://x.test/r" };
      expect((await renderEmail({ template: "reset-password", props }, undefined, { locale: "de" })).subject).toBe("Passwort zurücksetzen");
      expect((await renderEmail({ template: "reset-password", props })).subject).toBe("Reset your password");
      expect((await renderEmail({ template: "reset-password", props }, undefined, { locale: "fr" as never })).subject).toBe("Reset your password");
    });

    it("translates the default footer but keeps the admin's own", async () => {
      const props = { url: "https://x.test/m" };
      expect((await renderEmail({ template: "magic-link", props }, undefined, { locale: "de" })).text).toContain("Gesendet von MeetPad.");
      const own = await renderEmail({ template: "magic-link", props }, { ...DEFAULT_EMAIL_BRANDING, customFooter: "Acme Inc." }, { locale: "de" });
      expect(own.text).toContain("Acme Inc.");
    });
  });

  describe("an administrator signed in as you (ADM-016)", () => {
    const props = {
      name: "Mo",
      adminName: "Ada <b>",
      mode: "read" as const,
      reason: "Your booking page shows no times",
      start: Date.parse("2030-01-07T10:00:00Z"),
      end: Date.parse("2030-01-07T11:00:00Z"),
      timeZone: "Europe/Berlin",
      hour12: false,
      url: "https://x.test/settings/security",
    };

    it("says who, when, why, how, until when, and links to Settings > Security", async () => {
      const email = await renderEmail({ template: "impersonation-started", props });
      expect(email.subject).toBe("Ada <b> signed in as you on MeetPad");
      expect(email.html).not.toContain("Ada <b>");
      expect(email.text).toContain("Ada <b>");
      expect(email.text).toContain("Your booking page shows no times");
      expect(email.text).toContain("View only");
      expect(email.text).toContain("Monday, January 7, 2030, 11:00");
      expect(email.text).toContain("12:00");
      expect(email.text).toContain("one hour");
      expect(email.text).toContain("Settings > Security");
      expect(email.text).toContain("https://x.test/settings/security");
      expect(email.text).not.toContain("If you didn’t request this");
      const write = await renderEmail({ template: "impersonation-started", props: { ...props, mode: "write", hour12: true } });
      expect(write.text).toContain("Changes allowed");
      expect(write.text).toMatch(/11:00\sAM/);
    });

    it("is written in the member's language", async () => {
      const email = await renderEmail({ template: "impersonation-started", props }, undefined, { locale: "de" });
      expect(email.subject).toBe("Ada <b> hat sich bei MeetPad als Sie angemeldet");
      expect(email.html).toContain('lang="de"');
      expect(email.text).toContain("Nur ansehen");
      expect(email.text).toContain("Montag, 7. Januar 2030, 11:00");
      expect(email.text).toContain("Einstellungen > Sicherheit");
      expect(email.text).toContain("Ihr");
      const write = await renderEmail({ template: "impersonation-started", props: { ...props, mode: "write" } }, undefined, { locale: "de" });
      expect(write.text).toContain("Änderungen erlaubt");
    });

    it("keeps the instance's own footer", async () => {
      const email = await renderEmail({ template: "impersonation-started", props }, { ...DEFAULT_EMAIL_BRANDING, customFooter: "Acme Inc." });
      expect(email.text).toContain("Acme Inc.");
    });
  });

  describe("instance branding (ADM-011)", () => {
    const acme = {
      ...DEFAULT_EMAIL_BRANDING,
      appName: "Acme Meet",
      logoUrl: "https://cal.acme.test/api/branding/logo?v=abc",
      buttonColor: "#1d4ed8",
      customFooter: "Acme Inc., 1 Main St",
    };

    it("names the instance instead of MeetPad and uses its footer, logo and button color", async () => {
      const email = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } }, acme);
      expect(email.html).toContain("Sign in to Acme Meet");
      expect(email.html).not.toContain("MeetPad");
      expect(email.text).toContain("Acme Inc., 1 Main St");
      expect(email.html).toContain('src="https://cal.acme.test/api/branding/logo?v=abc"');
      expect(email.html).toContain("background-color:#1d4ed8");
    });

    it("keeps the MeetPad footer and shows MeetPad's mark by default", async () => {
      const email = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } });
      expect(email.text).toContain("Sent by MeetPad.");
      const img = email.html.match(/<img [^>]*>/g) ?? [];
      expect(img).toHaveLength(1);
      expect(img[0]).toContain(`src="${DEFAULT_EMAIL_BRANDING.markUrl}"`);
      expect(img[0]).toMatch(/width="32"/);
      expect(img[0]).toMatch(/height="32"/);
    });

    it("shows the mark from the app's address without an operator logo, and the operator's logo instead when there is one", async () => {
      const markUrl = "https://cal.acme.test/brand/mark-192.png";
      const mark = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } }, { ...acme, logoUrl: null, markUrl });
      expect(mark.html).toContain(`src="${markUrl}"`);
      const logo = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } }, { ...acme, markUrl });
      expect(logo.html).toContain('src="https://cal.acme.test/api/branding/logo?v=abc"');
      expect(logo.html).not.toContain(markUrl);
      // An operator's SVG logo, which mail can't show: no image, the name as before, never MeetPad's mark.
      const svgOnly = await renderEmail({ template: "magic-link", props: { url: "https://x.test/m?token=1" } }, { ...acme, logoUrl: null, markUrl: null });
      expect(svgOnly.html).not.toMatch(/<img /);
    });

    it("names the instance in subjects", async () => {
      const email = await renderEmail(
        {
          template: "team-invitation",
          props: { inviterName: "Ada", teamName: "Sales", role: "member", url: "https://x.test/i" },
        },
        acme,
      );
      expect(email.subject).toBe("Ada invited you to Sales on Acme Meet");
    });
  });

  describe("a workflow mail's button opens the mail's own page, or there is none", () => {
    const base = { subject: "Response to Intake", body: "Hello,\n\nThese answers to Intake were sent." };
    const links = (html: string) => [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>/g)].map((m) => m[1]);

    it("a mail with no page of its own (a form submitter, a fixed address) has no button, in HTML or text", async () => {
      const email = await renderEmail({ template: "workflow", props: base });
      expect(links(email.html)).toEqual([]);
      expect(email.html).not.toContain("View booking");
      expect(email.text).not.toContain("View booking");
      expect(email.text).not.toMatch(/https?:\/\//);
      expect(email.text).toContain("These answers to Intake were sent.");
    });

    it("a mail about a booking keeps its button to the booking", async () => {
      const email = await renderEmail({ template: "workflow", props: { ...base, bookingUrl: "https://cal.example.com/booking/u1" } });
      expect(links(email.html)).toEqual(["https://cal.example.com/booking/u1"]);
      expect(email.text).toContain("View booking https://cal.example.com/booking/u1");
    });

    it("the form owner's mail opens the form's responses, under the app's own label for them", async () => {
      const url = "https://cal.example.com/routing-forms/f1?tab=responses";
      const en = await renderEmail({ template: "workflow", props: { ...base, responsesUrl: url } });
      expect(links(en.html.replace(/&amp;/g, "&"))).toEqual([url]);
      expect(en.text).toContain(`Responses ${url}`);
      expect(en.text).not.toContain("View booking");
      const de = await renderEmail({ template: "workflow", props: { ...base, responsesUrl: url } }, undefined, { locale: "de" });
      expect(de.text).toContain(`Antworten ${url}`);
    });

    it("a mail about a member's own event type opens it under the app's own label for it, not 'View booking'", async () => {
      const url = "https://cal.example.com/event-types/et1";
      const en = await renderEmail({ template: "workflow", props: { ...base, eventTypeUrl: url } });
      expect(links(en.html)).toEqual([url]);
      expect(en.text).toContain(`Edit event type ${url}`);
      expect(en.html).not.toContain("View booking");
      expect(en.text).not.toContain("View booking");
      const de = await renderEmail({ template: "workflow", props: { ...base, eventTypeUrl: url } }, undefined, { locale: "de" });
      expect(de.text).toContain(`Terminart bearbeiten ${url}`);
      expect(de.text).not.toContain("Buchung ansehen");
    });
  });

  describe("a link written out in full (it carries a token, so it is long)", () => {
    const url = `https://cal.example.com/api/auth/verify-email?token=${"a1B2".repeat(20)}&callbackURL=%2Fhome`;
    const html = (s: string) => s.replace(/&amp;/g, "&");
    /** The link elements whose text is the whole address. */
    const written = (s: string) => [...html(s).matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].filter((m) => m[2] === url).map((m) => m[1]!);

    it.each([
      ["verify-email", { name: "Ada", url }],
      ["reset-password", { name: "Ada", url }],
      ["magic-link", { url }],
      ["impersonation-started", { name: "Mo", adminName: "Ada", mode: "read", reason: "Help", start: 0, end: 3_600_000, timeZone: "UTC", hour12: false, url }],
    ] as const)("%s: is one working link that may wrap anywhere on a phone", async (template, props) => {
      const email = await renderEmail({ template, props } as never);
      const links = written(email.html);
      expect(links).toHaveLength(1);
      expect(links[0]).toContain(`href="${url}"`);
      // Mail apps wrap a word only where it may break: the address may break between any two characters.
      expect(links[0]).toMatch(/word-break:break-all/);
      expect(links[0]).toMatch(/overflow-wrap:anywhere/);
      // The text version keeps the address whole, once on the paste line.
      expect(email.text).toContain(`: ${url}`);
      expect(email.text.split(url)).toHaveLength(3);
    });

    it("lets the sign-in addresses of the organizations found wrap too", async () => {
      const long = `https://${"a-very-long-organization-name".repeat(3)}.example.com/login`;
      const email = await renderEmail({ template: "sign-in-places", props: { organizations: [{ name: "Acme", url: long }], signupUrl: "https://x.test/start", locale: "en" } });
      const [link] = [...email.html.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].filter((m) => m[2] === long);
      expect(link?.[1]).toMatch(/word-break:break-all/);
    });
  });

  describe("long words and links wrap on a phone, in every mail", () => {
    const long = `https://cal.example.com/booking/${"u1".repeat(12)}?token=${"a1B2".repeat(20)}`;
    const view = {
      audience: "attendee" as const, title: `Intro ${long}`, start: 0, end: 1_800_000, timeZone: "UTC", locale: "en", hour12: false,
      hostName: "Ada", attendeeName: "Grace", attendeeEmail: "grace@example.com", location: long, manageUrl: long, answers: [{ label: "Site", value: long }], notes: long,
    };
    const ics = { method: "REQUEST" as const, content: "BEGIN:VCALENDAR" };
    const samples: EmailContent[] = [
      { template: "verify-email", props: { name: "Ada", url: long } },
      { template: "reset-password", props: { name: "Ada", url: long } },
      { template: "magic-link", props: { url: long } },
      { template: "team-invitation", props: { teamName: "Sales", inviterName: "Ada", role: "member", url: long } },
      { template: "instance-invitation", props: { inviterName: "Ada", role: "user", url: long } },
      { template: "impersonation-started", props: { name: "Mo", adminName: "Ada", mode: "read", reason: long, start: 0, end: 3_600_000, timeZone: "UTC", hour12: false, url: long } },
      { template: "hosted-lifecycle", props: { stage: "welcome", organizationName: "Acme", url: long, date: 0, timeZone: "UTC" } },
      { template: "signup-code", props: { code: "123456", url: long, locale: "en" } },
      { template: "sign-in-places", props: { organizations: [{ name: "Acme", url: long }], signupUrl: long, locale: "en" } },
      { template: "booking-scheduled", props: { ...view, ics, rescheduled: false } },
      { template: "booking-requested", props: { ...view, audience: "host", acceptUrl: long, rejectUrl: long } },
      { template: "booking-rejected", props: { ...view, reason: long, rebookUrl: long } },
      { template: "workflow", props: { subject: `Confirmed: ${long}`, body: `Hi Grace,\n\nHost: Ada\nDetails: ${long}`, bookingUrl: long } },
      { template: "event-type-renamed", props: { oldSlug: "a".repeat(60), newSlug: `${"a".repeat(60)}-personal`, url: long } },
      { template: "integration-error", props: { name: "Ada", provider: "Google", account: long, url: long } },
      { template: "calendar-unreadable", props: { name: "Ada", provider: "Google", account: long, url: long } },
      { template: "reschedule-requested", props: { ...view, message: long, rescheduleUrl: long } },
      { template: "booking-cancelled", props: { ...view, ics, cancelledBy: "host", reason: long, rebookUrl: long } },
    ];

    it("has a sample of every mail", () => {
      expect(samples.map((s) => s.template).sort()).toEqual(emailContent.options.map((o) => o.shape.template.value).sort());
      for (const sample of samples) expect(emailContent.safeParse(sample).success, sample.template).toBe(true);
    });

    it.each(samples.map((s) => [s.template, s] as const))("%s: a line break is a <br>, so the plain text keeps it", async (_, sample) => {
      // The plain-text part folds a bare newline inside a paragraph into a space; a <br> stays a line break.
      const { html } = await renderEmail(sample);
      const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
      expect(paragraphs.length).toBeGreaterThan(0);
      for (const inner of paragraphs) expect(inner, sample.template).not.toMatch(/\n/);
    });

    it("the workflow mail's plain text keeps its lines, a long link whole on its own", async () => {
      const { text } = await renderEmail(samples.find((s) => s.template === "workflow")!);
      expect(text).toContain(`Hi Grace,\n\nHost: Ada\nDetails: ${long}\n`);
    });

    it("a text written with Windows line ends keeps its paragraphs and lines", async () => {
      const { text } = await renderEmail({ template: "workflow", props: { subject: "Hi", body: "Hi Grace,\r\n\r\nHost: Ada\r\nWhere: Main St 1" } });
      expect(text).toContain("Hi Grace,\n\nHost: Ada\nWhere: Main St 1");
    });

    it.each(["\n", "\n\n\n"])("a text that ends in line breaks (%j) ends without an empty line or paragraph", async (end) => {
      const { html } = await renderEmail({ template: "workflow", props: { subject: "Hi", body: `Hi Grace,\n\nSee you then.${end}` } });
      expect(html).toMatch(/See you then\.(<!-- -->)?<\/span><\/p>/);
      expect(html).not.toMatch(/<p\b[^>]*>(<span>)?(<br\/?>)?(<\/span>)?<\/p>/);
    });

    it.each(samples.map((s) => [s.template, s] as const))("%s: every paragraph and heading may break a long word where it must", async (_, sample) => {
      const { html } = await renderEmail(sample);
      const blocks = [...html.matchAll(/<(p|h1)\b[^>]*>/g)].map((m) => m[0]);
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) expect(block).toMatch(/overflow-wrap:anywhere/);
    });
  });

  describe("a member's event type renamed for a team's managed one", () => {
    const props = { oldSlug: "intro", newSlug: "intro-personal", url: "https://cal.example.com/event-types/et1" };

    it("reads as before in English, with the app's footer for its own users and the button to the event type", async () => {
      const en = await renderEmail({ template: "event-type-renamed", props });
      expect(en.subject).toBe("Your event type /intro was renamed");
      expect(en.text).toContain("Your team’s managed event type now uses /intro, so yours was renamed to /intro-personal and hidden. Nothing was deleted, and existing bookings are unchanged.");
      expect(en.text).toContain("Edit event type https://cal.example.com/event-types/et1");
      expect(en.text).toContain("Sent by MeetPad. If you didn’t request this, you can ignore it.");
      expect(en.text).not.toContain("on behalf of your host");
    });

    it("is written in the member's language, subject and text too", async () => {
      const de = await renderEmail({ template: "event-type-renamed", props }, undefined, { locale: "de" });
      expect(de.subject).toBe("Ihre Terminart /intro wurde umbenannt");
      expect(de.text).toContain("/intro-personal");
      expect(de.text).toContain("Terminart bearbeiten https://cal.example.com/event-types/et1");
      expect(de.text).toContain("Gesendet von MeetPad.");
      expect(de.text).not.toMatch(/Your event type|renamed|on behalf/);
    });
  });
});
