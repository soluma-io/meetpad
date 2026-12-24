import { describe, expect, it, vi } from "vitest";
import { readSlots, SlotsRefused } from "./slots-response";

/** An answer whose body never ends on its own, as an unread one stays in the browser: only reading or cancelling ends it. */
function open(status: number, text: string) {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
    },
    cancel,
  });
  return { res: new Response(body, { status, headers: { "content-type": "application/json" } }), cancel };
}

describe("readSlots", () => {
  it("cancels the body of a refusal it doesn't read, so the request ends", async () => {
    const { res, cancel } = open(404, '{"error":"Not found"}');
    await expect(readSlots(res)).rejects.toThrow("404");
    expect(cancel).toHaveBeenCalled();
    expect(res.bodyUsed || cancel.mock.calls.length > 0).toBe(true);
  });

  it("reads a pause's message", async () => {
    const res = new Response(JSON.stringify({ error: "PAUSED", message: "Bookings are paused." }), { status: 403 });
    const error = await readSlots(res).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SlotsRefused);
    expect((error as SlotsRefused).text).toBe("Bookings are paused.");
    expect(res.bodyUsed).toBe(true);
  });

  it("returns the slots", async () => {
    const res = new Response(JSON.stringify({ slots: [{ start: 1, end: 2 }] }), { status: 200 });
    expect(await readSlots(res)).toEqual({ slots: [{ start: 1, end: 2 }] });
  });
});
