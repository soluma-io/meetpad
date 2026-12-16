import { describe, expect, it } from "vitest";
import { createHttpSender } from "./http";
import { smsSenderFromEnv } from "./index";

function fake(status: number, body: unknown = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

const options = { url: "https://sms.example.test/send", token: "secret", from: "MeetPad" };

describe("createHttpSender", () => {
  it("posts JSON with a bearer token and returns the response id", async () => {
    const { fetch, calls } = fake(200, { id: "m-1" });
    const result = await createHttpSender({ ...options, fetch }).send({ to: "+14155550100", body: "Hello" });
    expect(result).toEqual({ ok: true, providerId: "m-1" });
    expect(calls[0].url).toBe(options.url);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ to: "+14155550100", from: "MeetPad", body: "Hello" });
  });

  it("uses an empty id when the response has none", async () => {
    const result = await createHttpSender({ ...options, fetch: fake(200).fetch }).send({ to: "+14155550100", body: "x" });
    expect(result).toEqual({ ok: true, providerId: "" });
  });

  it("reports a non-2xx instead of throwing", async () => {
    expect(await createHttpSender({ ...options, fetch: fake(400).fetch }).send({ to: "+1", body: "x" })).toMatchObject({ ok: false, permanent: true, optedOut: false });
    expect(await createHttpSender({ ...options, fetch: fake(503).fetch }).send({ to: "+1", body: "x" })).toMatchObject({ ok: false, permanent: false });
    const broken = createHttpSender({ ...options, fetch: async () => { throw new Error("boom"); } });
    expect(await broken.send({ to: "+1", body: "x" })).toMatchObject({ ok: false, permanent: false });
  });
});

describe("smsSenderFromEnv", () => {
  const env = {
    SMS_PROVIDER: "none" as const,
    TWILIO_ACCOUNT_SID: "AC1",
    TWILIO_AUTH_TOKEN: "t",
    TWILIO_FROM: "+14155550199",
    TWILIO_MESSAGING_SERVICE_SID: undefined,
    SMS_HTTP_URL: "https://sms.example.test/send",
    SMS_HTTP_TOKEN: "tok",
    SMS_HTTP_FROM: undefined,
    WEBHOOK_ALLOW_PRIVATE: false,
  };

  it("is null for none and builds the configured provider", () => {
    expect(smsSenderFromEnv(env)).toBeNull();
    expect(smsSenderFromEnv({ ...env, SMS_PROVIDER: "twilio" }, fake(200).fetch)?.provider).toBe("twilio");
    expect(smsSenderFromEnv({ ...env, SMS_PROVIDER: "http" }, fake(200).fetch)?.provider).toBe("http");
  });
});
