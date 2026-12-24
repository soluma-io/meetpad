import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./defaults";
import { DEFAULT_EMAIL_BRANDING, emailBranding, emailFooter } from "./email-branding";

describe("emailBranding", () => {
  it("uses the MeetPad name by default", () => {
    expect(DEFAULT_EMAIL_BRANDING).toMatchObject({
      appName: "MeetPad",
      logoUrl: null,
      markUrl: "http://localhost/brand/mark-192.png",
      buttonColor: "#111827",
      buttonTextColor: "#ffffff",
      customFooter: null,
    });
  });

  it("uses the app name, a custom footer and an absolute raster logo URL", () => {
    const branding = emailBranding(
      { ...DEFAULT_SETTINGS, appName: "Acme Meet", emailFooterText: "Acme Inc., 1 Main St", emailButtonColor: "#fde68a", assets: { logo: { sha256: "f".repeat(64), mimeType: "image/png" } } },
      "https://cal.acme.test",
    );
    expect(branding).toMatchObject({
      appName: "Acme Meet",
      logoUrl: `https://cal.acme.test/api/branding/logo?v=${"f".repeat(16)}`,
      buttonTextColor: "#0f172a",
      customFooter: "Acme Inc., 1 Main St",
    });
  });

  it("puts MeetPad's mark on the app's own address, for mails without an operator logo", () => {
    expect(emailBranding(DEFAULT_SETTINGS, "https://cal.acme.test/").markUrl).toBe("https://cal.acme.test/brand/mark-192.png");
  });

  it("leaves out SVG logos, and puts no MeetPad mark in their place: the operator's own logo still wins", () => {
    const branding = emailBranding({ ...DEFAULT_SETTINGS, assets: { logo: { sha256: "a".repeat(64), mimeType: "image/svg+xml" } } }, "https://x.test");
    expect(branding.logoUrl).toBeNull();
    expect(branding.markUrl).toBeNull();
  });

  it("names the app in the default footers", () => {
    expect(emailFooter({ appName: "Acme", emailFooterText: null }, "account")).toMatch(/^Sent by Acme\./);
    expect(emailFooter({ appName: "Acme", emailFooterText: null }, "booking")).toBe("Sent by Acme on behalf of your host.");
    expect(emailFooter({ appName: "Acme", emailFooterText: null }, "booking", "de")).toBe("Gesendet von Acme im Auftrag Ihres Gastgebers.");
    expect(emailFooter({ appName: "Acme", emailFooterText: "Own" }, "booking", "de")).toBe("Own");
  });
});
