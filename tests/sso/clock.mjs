/**
 * Test-only clock offset for the SSO lab's app server (`node --import ./tests/sso/clock.mjs`):
 * `Date` runs ahead of or behind the real clock by the milliseconds written in
 * `SSO_LAB_CLOCK_FILE` (empty or missing: no offset). The identity provider keeps the real time,
 * so the tests see MeetPad's clock skewed against it, both ways, without touching the host clock.
 * Never load it in production.
 */
import { readFileSync } from "node:fs";

const file = process.env.SSO_LAB_CLOCK_FILE;
const RealDate = globalThis.Date;
let cached = { at: -Infinity, offset: 0 };

function offset() {
  const now = RealDate.now();
  // Re-read at most every 100 ms: Date.now() is called very often.
  if (now - cached.at < 100) return cached.offset;
  let value = 0;
  try {
    value = Number(readFileSync(file, "utf8").trim()) || 0;
  } catch {
    value = 0;
  }
  cached = { at: now, offset: value };
  return value;
}

if (file) {
  const now = () => RealDate.now() + offset();
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget === globalThis.Date ? target : newTarget);
    },
    apply() {
      return new RealDate(now()).toString();
    },
    get(target, property, receiver) {
      if (property === "now") return now;
      return Reflect.get(target, property, receiver);
    },
  });
}
