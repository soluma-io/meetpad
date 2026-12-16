import { describe, it } from "vitest";
import { expectNamespaceComplete } from "@/lib/i18n/testing";

describe("signup messages", () => {
  it("is complete in en and de", () => expectNamespaceComplete("signup"));
});
