import { describe, expect, it } from "vitest";
import { isSavedEndpoint } from "./endpoint";

describe("isSavedEndpoint", () => {
  it("knows a typed endpoint is the saved one when the server only wrote it its own way", () => {
    expect(isSavedEndpoint("https://hooks.example.com", "https://hooks.example.com/")).toBe(true);
    expect(isSavedEndpoint(" https://Hooks.Example.com:443/in ", "https://hooks.example.com/in")).toBe(true);
    expect(isSavedEndpoint("https://hooks.example.com/in", "https://hooks.example.com/in")).toBe(true);
  });

  it("tells another endpoint, or one that is not a URL yet, apart", () => {
    expect(isSavedEndpoint("https://hooks.example.com/in", "https://hooks.example.com/out")).toBe(false);
    expect(isSavedEndpoint("hooks.example.com", "https://hooks.example.com/")).toBe(false);
    expect(isSavedEndpoint("", "https://hooks.example.com/")).toBe(false);
  });
});
