import { describe, expect, it } from "vitest";
import { EnvValidationError, getEnv, parseEnv, resetEnvCache } from "./env";

const KEY = Buffer.alloc(32, 1).toString("base64");

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "a".repeat(32),
  ENCRYPTION_KEY: KEY,
  SMTP_HOST: "localhost",
  SMTP_FROM: "MeetPad <no-reply@localhost>",
};

describe("getEnv", () => {
  it("parses process.env once and caches the result until reset", () => {
    const saved = { ...process.env };
    try {
      process.env = { ...saved, ...base };
      resetEnvCache();
      const first = getEnv();
      process.env.APP_URL = "https://changed.example.com";
      expect(getEnv()).toBe(first);
      resetEnvCache();
      expect(getEnv().APP_URL).toBe("https://changed.example.com");
    } finally {
      process.env = saved;
      resetEnvCache();
    }
  });
});

describe("parseEnv", () => {
  it("parses a minimal valid environment with defaults", () => {
    const env = parseEnv(base);
    expect(env.APP_URL).toBe("http://localhost:3000");
    expect(env.SMTP_PORT).toBe(587);
    expect(env.SMTP_SECURE).toBe(false);
    expect(env.SIGNUP_MODE).toBe("open");
    expect(env.WORKER_MODE).toBe("external");
    expect(env.MIGRATE_ON_START).toBe(true);
    expect(env.SOURCE_URL).toBe("https://github.com/soluma-io/meetpad");
    expect(env.ALLOW_PRIVATE_NETWORK_INTEGRATIONS).toBe(false);
    expect(env.WEBHOOK_ALLOW_PRIVATE).toBe(false);
  });

  it("parses WEBHOOK_ALLOW_PRIVATE as a boolean", () => {
    expect(parseEnv({ ...base, WEBHOOK_ALLOW_PRIVATE: "true" }).WEBHOOK_ALLOW_PRIVATE).toBe(true);
    expect(parseEnv({ ...base, WEBHOOK_ALLOW_PRIVATE: "" }).WEBHOOK_ALLOW_PRIVATE).toBe(false);
  });

  it("turns the meeting server on only when both URL and secret are set (INT-016)", () => {
    expect(parseEnv(base).meetingServer).toBeNull();
    expect(parseEnv({ ...base, MEETING_SERVER_URL: "http://meet:3000/call/api" }).meetingServer).toBeNull();
    const env = parseEnv({ ...base, MEETING_SERVER_URL: "http://meet:3000/call/api/", MEETING_SERVER_SECRET: "s".repeat(32), MEETING_SERVER_NAME: "Team Meet" });
    expect(env.meetingServer).toEqual({ url: "http://meet:3000/call/api", secret: "s".repeat(32), name: "Team Meet" });
    expect(parseEnv({ ...base, MEETING_SERVER_URL: "http://meet:3000", MEETING_SERVER_SECRET: "s".repeat(32) }).meetingServer?.name).toBe("Video call");
    expect(() => parseEnv({ ...base, MEETING_SERVER_URL: "http://meet:3000", MEETING_SERVER_SECRET: "short" })).toThrow(EnvValidationError);
  });

  it("strips a trailing slash from APP_URL", () => {
    expect(parseEnv({ ...base, APP_URL: "https://cal.example.com/" }).APP_URL).toBe("https://cal.example.com");
  });

  it("takes an optional ICAL_UID_DOMAIN, a domain name", () => {
    expect(parseEnv(base).ICAL_UID_DOMAIN).toBeUndefined();
    expect(parseEnv({ ...base, ICAL_UID_DOMAIN: " Cal.Example.com " }).ICAL_UID_DOMAIN).toBe("cal.example.com");
    expect(() => parseEnv({ ...base, ICAL_UID_DOMAIN: "https://cal.example.com" })).toThrow(/ICAL_UID_DOMAIN/);
  });

  it("names every missing or invalid variable in the error", () => {
    const run = () => parseEnv({ APP_URL: "not-a-url" });
    expect(run).toThrow(EnvValidationError);
    try {
      run();
    } catch (error) {
      const message = (error as Error).message;
      for (const name of ["DATABASE_URL", "APP_URL", "AUTH_SECRET", "ENCRYPTION_KEY"]) {
        expect(message).toContain(name);
      }
    }
  });

  it("rejects an encryption key that is not 32 bytes", () => {
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") })).toThrow(/ENCRYPTION_KEY/);
    expect(() => parseEnv({ ...base, NODE_ENV: "production", ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") })).toThrow(/not random/);
  });

  it("rejects a short AUTH_SECRET", () => {
    expect(() => parseEnv({ ...base, AUTH_SECRET: "short" })).toThrow(/AUTH_SECRET/);
  });

  it("parses boolean-like strings", () => {
    const env = parseEnv({ ...base, SMTP_SECURE: "true", MIGRATE_ON_START: "false" });
    expect(env.SMTP_SECURE).toBe(true);
    expect(env.MIGRATE_ON_START).toBe(false);
  });

  it("enables an OAuth provider only when both id and secret are present", () => {
    expect(parseEnv({ ...base, GOOGLE_CLIENT_ID: "id" }).oauth.google).toBeNull();
    expect(parseEnv({ ...base, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" }).oauth.google).toEqual({
      clientId: "id",
      clientSecret: "s",
    });
    expect(parseEnv({ ...base, MICROSOFT_CLIENT_ID: "id", MICROSOFT_CLIENT_SECRET: "s" }).oauth.microsoft).toEqual({
      clientId: "id",
      clientSecret: "s",
      tenantId: "common",
    });
  });

  describe("single sign-on (AUTH-007)", () => {
    const oidc = { OIDC_ISSUER: "https://id.example.com/", OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret" };

    it("is off unless issuer, client id and secret are all set", () => {
      expect(parseEnv(base).oidc).toBeNull();
      expect(parseEnv(base).OIDC_ONLY).toBe(false);
      for (const missing of Object.keys(oidc)) {
        expect(parseEnv({ ...base, ...oidc, [missing]: "" }).oidc).toBeNull();
      }
    });

    it("applies defaults and strips the issuer's trailing slash", () => {
      expect(parseEnv({ ...base, ...oidc }).oidc).toEqual({
        issuer: "https://id.example.com",
        clientId: "client",
        clientSecret: "secret",
        name: "Single sign-on",
        scopes: ["openid", "email", "profile"],
      });
    });

    it("takes a button label and space-separated scopes", () => {
      const env = parseEnv({ ...base, ...oidc, OIDC_NAME: " Acme ID ", OIDC_SCOPES: " openid  email\tgroups openid " });
      expect(env.oidc).toMatchObject({ name: "Acme ID", scopes: ["openid", "email", "groups"] });
    });

    it("rejects scopes without openid, and an issuer that isn't an http(s) URL", () => {
      expect(() => parseEnv({ ...base, ...oidc, OIDC_SCOPES: "email profile" })).toThrow(/OIDC_SCOPES must include openid/);
      expect(() => parseEnv({ ...base, ...oidc, OIDC_ISSUER: "id.example.com" })).toThrow(/OIDC_ISSUER/);
      expect(() => parseEnv({ ...base, ...oidc, OIDC_ISSUER: "ftp://id.example.com" })).toThrow(/OIDC_ISSUER must be an http\(s\) URL/);
    });

    it("requires https for the issuer in production only", () => {
      const prodKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64");
      const prod = { ...base, NODE_ENV: "production", ENCRYPTION_KEY: prodKey };
      expect(() => parseEnv({ ...prod, ...oidc, OIDC_ISSUER: "http://id.example.com" })).toThrow(/OIDC_ISSUER must use https/);
      expect(parseEnv({ ...prod, ...oidc }).oidc?.issuer).toBe("https://id.example.com");
      expect(parseEnv({ ...base, ...oidc, OIDC_ISSUER: "http://localhost:8080/realms/dev" }).oidc?.issuer).toBe("http://localhost:8080/realms/dev");
    });

    it("parses OIDC_ONLY, and refuses it without a configured provider", () => {
      expect(parseEnv({ ...base, ...oidc, OIDC_ONLY: "true" }).OIDC_ONLY).toBe(true);
      expect(parseEnv({ ...base, OIDC_ONLY: "false" }).OIDC_ONLY).toBe(false);
      expect(() => parseEnv({ ...base, OIDC_ONLY: "true" })).toThrow(/OIDC_ONLY needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET/);
      expect(() => parseEnv({ ...base, ...oidc, OIDC_CLIENT_SECRET: "", OIDC_ONLY: "1" })).toThrow(/OIDC_ONLY/);
      expect(() => parseEnv({ ...base, ...oidc, OIDC_ONLY: "yes" })).toThrow(/OIDC_ONLY/);
    });

    describe("calendars from the sign-in provider (INT-017)", () => {
      const scopes = { OIDC_SCOPES: "openid email profile offline_access urn:ietf:params:oauth:scope:calendars" };

      it("adds the CalDAV URL to the provider, kept as given", () => {
        const env = parseEnv({ ...base, ...oidc, ...scopes, OIDC_CALDAV_URL: "https://mail.example.com/dav/cal/" });
        expect(env.oidc?.caldavUrl).toBe("https://mail.example.com/dav/cal/");
        expect(parseEnv({ ...base, ...oidc }).oidc?.caldavUrl).toBeUndefined();
        expect(parseEnv({ ...base, ...oidc, OIDC_CALDAV_URL: "" }).oidc?.caldavUrl).toBeUndefined();
      });

      it("needs the provider and offline_access", () => {
        const url = { OIDC_CALDAV_URL: "https://mail.example.com/dav/cal" };
        expect(() => parseEnv({ ...base, ...scopes, ...url })).toThrow(/OIDC_CALDAV_URL needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET/);
        expect(() => parseEnv({ ...base, ...oidc, ...url })).toThrow(/OIDC_CALDAV_URL needs offline_access in OIDC_SCOPES/);
        expect(() => parseEnv({ ...base, ...oidc, ...url, OIDC_SCOPES: "openid email" })).toThrow(/offline_access/);
        expect(() => parseEnv({ ...base, ...oidc, ...scopes, OIDC_CALDAV_URL: "mail.example.com/dav" })).toThrow(/OIDC_CALDAV_URL/);
      });

      it("requires https in production unless private-network integrations are allowed", () => {
        const prodKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64");
        const prod = { ...base, ...oidc, ...scopes, NODE_ENV: "production", ENCRYPTION_KEY: prodKey, OIDC_CALDAV_URL: "http://mail:8080/dav/cal" };
        expect(() => parseEnv(prod)).toThrow(/OIDC_CALDAV_URL must use https in production/);
        expect(parseEnv({ ...prod, ALLOW_PRIVATE_NETWORK_INTEGRATIONS: "true" }).oidc?.caldavUrl).toBe("http://mail:8080/dav/cal");
      });
    });
  });

  describe("SMS (NTF-009)", () => {
    const twilio = { ...base, SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "tok", TWILIO_FROM: "+14155550199" };
    const http = { ...base, SMS_PROVIDER: "http", SMS_HTTP_URL: "https://sms.example.test/send", SMS_HTTP_TOKEN: "tok", SMS_INBOUND_SECRET: "s".repeat(32) };

    it("needs nothing for none and defaults the caps", () => {
      const env = parseEnv(base);
      expect(env.SMS_PROVIDER).toBe("none");
      expect(env.SMS_PER_NUMBER_DAILY).toBe(5);
      expect(env.SMS_DAILY_LIMIT).toBe(500);
      expect(parseEnv({ ...base, SMS_PER_NUMBER_DAILY: "", SMS_DAILY_LIMIT: "20" }).SMS_DAILY_LIMIT).toBe(20);
    });

    it("twilio needs the SID, the token and a sender", () => {
      expect(parseEnv(twilio).SMS_PROVIDER).toBe("twilio");
      expect(parseEnv({ ...twilio, TWILIO_FROM: "", TWILIO_MESSAGING_SERVICE_SID: "MG1" }).SMS_PROVIDER).toBe("twilio");
      expect(() => parseEnv({ ...twilio, TWILIO_AUTH_TOKEN: "" })).toThrow(/TWILIO_AUTH_TOKEN/);
      expect(() => parseEnv({ ...twilio, TWILIO_ACCOUNT_SID: "" })).toThrow(/TWILIO_ACCOUNT_SID/);
      expect(() => parseEnv({ ...twilio, TWILIO_FROM: "" })).toThrow(/TWILIO_FROM/);
    });

    it("http needs the URL, a token and a 32-character inbound secret", () => {
      expect(parseEnv(http).SMS_PROVIDER).toBe("http");
      expect(() => parseEnv({ ...http, SMS_INBOUND_SECRET: undefined })).toThrow(/SMS_INBOUND_SECRET/);
      expect(() => parseEnv({ ...http, SMS_INBOUND_SECRET: "s".repeat(31) })).toThrow(/SMS_INBOUND_SECRET/);
      expect(() => parseEnv({ ...http, SMS_HTTP_TOKEN: "" })).toThrow(/SMS_HTTP_TOKEN/);
      expect(() => parseEnv({ ...http, SMS_HTTP_URL: "" })).toThrow(/SMS_HTTP_URL/);
      const prodKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64");
      const prod = { ...http, NODE_ENV: "production", ENCRYPTION_KEY: prodKey };
      expect(parseEnv(prod).SMS_PROVIDER).toBe("http");
      expect(() => parseEnv({ ...prod, SMS_HTTP_URL: "http://sms.example.test/send" })).toThrow(/SMS_HTTP_URL must use https/);
    });
  });

  it("parses DEFAULT_LOCALE to a supported language, or leaves it undefined", () => {
    expect(parseEnv({ ...base, DEFAULT_LOCALE: "de" }).DEFAULT_LOCALE).toBe("de");
    expect(parseEnv(base).DEFAULT_LOCALE).toBeUndefined();
    expect(parseEnv({ ...base, DEFAULT_LOCALE: "" }).DEFAULT_LOCALE).toBeUndefined();
    expect(() => parseEnv({ ...base, DEFAULT_LOCALE: "xx" })).toThrow(/DEFAULT_LOCALE[\s\S]*en/);
  });

  it("rejects an unknown signup mode", () => {
    expect(() => parseEnv({ ...base, SIGNUP_MODE: "sometimes" })).toThrow(/SIGNUP_MODE/);
  });

  it("defaults trusted proxies to loopback and private networks, and parses a custom list", () => {
    expect(parseEnv(base).TRUSTED_PROXIES).toContain("10.0.0.0/8");
    expect(parseEnv({ ...base, TRUSTED_PROXIES: " 203.0.113.0/24 , 198.51.100.7/32 " }).TRUSTED_PROXIES).toEqual([
      "203.0.113.0/24",
      "198.51.100.7/32",
    ]);
  });

  it("parses the embed frame-ancestors allow-list (EMB-005)", () => {
    expect(parseEnv(base).EMBED_ALLOWED_ORIGINS).toEqual(["*"]);
    expect(parseEnv({ ...base, EMBED_ALLOWED_ORIGINS: "https://a.example https://*.b.example" }).EMBED_ALLOWED_ORIGINS).toEqual([
      "https://a.example",
      "https://*.b.example",
    ]);
    expect(() => parseEnv({ ...base, EMBED_ALLOWED_ORIGINS: "https://a.example; script-src *" })).toThrow(/EMBED_ALLOWED_ORIGINS/);
  });

  it("rejects the placeholder AUTH_SECRET in production only", () => {
    const placeholder = "change-me-to-a-long-random-string-at-least-32-chars";
    expect(() => parseEnv({ ...base, NODE_ENV: "production", AUTH_SECRET: placeholder })).toThrow(/AUTH_SECRET/);
    expect(parseEnv({ ...base, NODE_ENV: "development", AUTH_SECRET: placeholder }).AUTH_SECRET).toBe(placeholder);
  });

  it("maps offers to base domains, with a default offer and senders (0.34)", () => {
    const env = parseEnv({
      ...base,
      SMTP_FROM: "Soluma Meet <no-reply@soluma.io>",
      PLATFORM_BASE_DOMAINS: "hosted=meetpad.app,soluma=meet.soluma.io",
      PLATFORM_DEFAULT_OFFER: "soluma",
      PLATFORM_SENDERS: "hosted=MeetPad",
    });
    expect(env.platform).toEqual({
      domains: { hosted: "meetpad.app", soluma: "meet.soluma.io" },
      defaultOffer: "soluma",
      defaultBaseDomain: "meet.soluma.io",
      senders: { hosted: '"MeetPad" <no-reply@soluma.io>' },
    });
    // The first offer is the default unless one is named.
    expect(parseEnv({ ...base, PLATFORM_BASE_DOMAINS: "hosted=meetpad.app,soluma=meet.soluma.io" }).platform.defaultOffer).toBe("hosted");
  });

  it("keeps PLATFORM_BASE_DOMAIN alone working: one base domain, no offers", () => {
    expect(parseEnv({ ...base, PLATFORM_BASE_DOMAIN: "Meet.Example.com" }).platform).toEqual({
      domains: {},
      defaultOffer: null,
      defaultBaseDomain: "meet.example.com",
      senders: {},
    });
    expect(parseEnv(base).platform).toEqual({ domains: {}, defaultOffer: null, defaultBaseDomain: null, senders: {} });
  });

  it("refuses offers that don't add up, at startup", () => {
    const offers = "hosted=meetpad.app,soluma=meet.soluma.io";
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: "meetpad.app" })).toThrow(/PLATFORM_BASE_DOMAINS .*offer=value/);
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: "hosted=meetpad" })).toThrow(/PLATFORM_BASE_DOMAINS .*domain name/);
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: offers, PLATFORM_BASE_DOMAIN: "meet.example.com" })).toThrow(/PLATFORM_BASE_DOMAIN is replaced/);
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: offers, PLATFORM_DEFAULT_OFFER: "gold" })).toThrow(/PLATFORM_DEFAULT_OFFER must be one of .*hosted, soluma/);
    expect(() => parseEnv({ ...base, PLATFORM_DEFAULT_OFFER: "hosted" })).toThrow(/PLATFORM_DEFAULT_OFFER needs PLATFORM_BASE_DOMAINS/);
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: offers, PLATFORM_SENDERS: "gold=Gold" })).toThrow(/PLATFORM_SENDERS gold is not an offer/);
    expect(() => parseEnv({ ...base, PLATFORM_BASE_DOMAINS: offers, PLATFORM_SENDERS: "hosted=MeetPad <nope>" })).toThrow(/PLATFORM_SENDERS hosted: .*not an email address/);
  });

  it("treats empty strings as unset", () => {
    const env = parseEnv({ ...base, SMTP_USER: "", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" });
    expect(env.SMTP_USER).toBeUndefined();
    expect(env.oauth.google).toBeNull();
  });
});
