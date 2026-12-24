import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as fakeStripe from "../e2e/fake-stripe-server";

/**
 * The fake Stripe stops with the run that started it: when the process it was told to stop with
 * (FAKE_STRIPE_STOP_WITH: the lab, or Playwright's runner) is gone, or its own file is (its
 * worktree was removed). Left running, it holds its port and memory long after the run.
 */

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});

const exited = (child: ChildProcess, ms: number) =>
  new Promise<boolean>((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done(true);
    const timer = setTimeout(() => done(false), ms);
    child.once("exit", () => {
      clearTimeout(timer);
      done(true);
    });
  });

const listening = (child: ChildProcess) =>
  new Promise<void>((done, fail) => {
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes("listening on")) done();
    });
    child.once("exit", (code) => fail(new Error(`the fake stopped before it listened (${code}): ${out}`)));
  });

describe("the fake Stripe's lifetime", () => {
  it("stops once the process it runs for is gone, as a lab or Playwright ends", async () => {
    const run = spawn("sleep", ["60"]);
    children.push(run);
    const fake = spawn(process.execPath, ["--import", "tsx", "tests/e2e/fake-stripe-server.ts"], {
      env: { ...process.env, FAKE_STRIPE_PORT: "0", FAKE_STRIPE_STOP_WITH: String(run.pid), FAKE_STRIPE_CHECK_MS: "100" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(fake);
    await listening(fake);
    expect(await exited(fake, 500)).toBe(false);
    run.kill("SIGKILL");
    expect(await exited(fake, 5_000)).toBe(true);
  });

  it("goes on when it has no process to stop with (CI starts it so)", async () => {
    const fake = spawn(process.execPath, ["--import", "tsx", "tests/e2e/fake-stripe-server.ts"], {
      env: { ...process.env, FAKE_STRIPE_PORT: "0", FAKE_STRIPE_STOP_WITH: "", FAKE_STRIPE_CHECK_MS: "100" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(fake);
    await listening(fake);
    expect(await exited(fake, 1_000)).toBe(false);
  });

  it("calls it gone when its file is removed (the worktree it ran from)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-stripe-"));
    const file = join(dir, "fake-stripe-server.ts");
    writeFileSync(file, "");
    let gone = 0;
    const watch = fakeStripe.stopWith({ file, everyMs: 20, onGone: () => gone++ });
    try {
      await new Promise((r) => setTimeout(r, 100));
      expect(gone).toBe(0);
      rmSync(dir, { recursive: true });
      await new Promise((r) => setTimeout(r, 200));
      expect(gone).toBe(1);
    } finally {
      clearInterval(watch);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
