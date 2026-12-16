import { describe, it } from "vitest";
import { expectNamespaceComplete, expectServerTextCataloged } from "@/lib/i18n/testing";

describe("welcome messages", () => {
  it("is complete in en and de", () => expectNamespaceComplete("welcome"));
  it("catalogs what the welcome steps' actions answer", () => expectServerTextCataloged(["features/hosted/server/onboarding-actions.ts"], "welcome"));
});
