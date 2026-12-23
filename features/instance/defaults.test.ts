import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, refuseOidcOnly, resolveCaptcha, resolveEmbedAllowedOrigins, resolveOidcOnly, withOrganizationChoices } from "./defaults";

const oidc = { name: "Example ID" };

describe("an organization's choices over the server's variables (ADR-0023, Stage 3)", () => {
  it("uses the variable while the organization has not chosen", () => {
    const env = { SIGNUP_MODE: "invite_only" as const, CAPTCHA: "altcha" as const, EMBED_ALLOWED_ORIGINS: ["https://s.example"], OIDC_ONLY: true, oidc, APP_URL: "https://x" };
    expect(withOrganizationChoices(env, DEFAULT_SETTINGS)).toEqual(env);
  });

  it("lets the organization's choice win", () => {
    const env = { SIGNUP_MODE: "invite_only" as const, CAPTCHA: "altcha" as const, EMBED_ALLOWED_ORIGINS: ["*"], OIDC_ONLY: true, oidc };
    const choices = { signupMode: "open" as const, captcha: "off" as const, embedAllowedOrigins: "https://a.example https://*.b.example", oidcOnly: false };
    expect(withOrganizationChoices(env, choices)).toEqual({
      SIGNUP_MODE: "open",
      CAPTCHA: "off",
      EMBED_ALLOWED_ORIGINS: ["https://a.example", "https://*.b.example"],
      OIDC_ONLY: false,
      oidc,
    });
  });

  it("falls back to the built-in defaults where a variable is missing", () => {
    expect(resolveCaptcha({ captcha: null }, undefined)).toBe("off");
    expect(resolveEmbedAllowedOrigins({ embedAllowedOrigins: null }, undefined)).toEqual(["*"]);
    expect(resolveOidcOnly({ oidcOnly: null }, { oidc })).toBe(false);
  });

  it("never signs in through the identity provider only without one", () => {
    expect(resolveOidcOnly({ oidcOnly: true }, { oidc: null, OIDC_ONLY: false })).toBe(false);
    expect(resolveOidcOnly({ oidcOnly: true }, { oidc })).toBe(true);
    expect(resolveOidcOnly({ oidcOnly: null }, { oidc, OIDC_ONLY: true })).toBe(true);
  });

  it("signs in through the identity provider only when the operator locked the organization's provider", () => {
    const locked = { name: "Example ID", locked: true };
    expect(resolveOidcOnly({ oidcOnly: false }, { oidc: locked, OIDC_ONLY: false })).toBe(true);
    expect(resolveOidcOnly({ oidcOnly: false }, { oidc: { ...locked, locked: false }, OIDC_ONLY: false })).toBe(false);
  });

  it("allows no framing when a stored list no longer parses", () => {
    expect(resolveEmbedAllowedOrigins({ embedAllowedOrigins: "none" }, ["*"])).toEqual(["'none'"]);
    expect(resolveEmbedAllowedOrigins({ embedAllowedOrigins: "not an origin" }, ["*"])).toEqual(["'none'"]);
  });

  it("refuses a choice for the provider only that could not hold", () => {
    // No provider: nobody could sign in.
    expect(refuseOidcOnly(true, null)).toBe("This server has no identity provider to sign in through.");
    // The operator fixed it: turning it off is refused, leaving it alone or on is not.
    expect(refuseOidcOnly(false, { locked: true })).toBe("Set for this server by its operator.");
    expect(refuseOidcOnly(null, { locked: true })).toBeNull();
    expect(refuseOidcOnly(true, { locked: true })).toBeNull();
    expect(refuseOidcOnly(undefined, { locked: true })).toBeNull();
    // The organization may choose.
    expect(refuseOidcOnly(false, { locked: false })).toBeNull();
    expect(refuseOidcOnly(true, {})).toBeNull();
    expect(refuseOidcOnly(false, null)).toBeNull();
  });
});
