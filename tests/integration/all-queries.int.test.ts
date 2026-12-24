import { createRequire } from "node:module";
import { sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { allQueries } from "@/db/all-queries";
import type { Database } from "@/db/client";
import * as schema from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { testDatabase } from "./helpers";
import { booker, form, MON, NOW, world } from "./team-fixtures";

/**
 * The production build bundles Drizzle more than once (route handlers, pages, instrumentation),
 * while the pool and its Drizzle instance are made once per process: a service then gets a
 * transaction whose class comes from another copy of Drizzle than its own. Drizzle's CommonJS
 * build, loaded beside the ES module build these tests import, is such a second copy.
 */
const require = createRequire(import.meta.url);
const otherDrizzle = require("drizzle-orm/node-postgres") as typeof import("drizzle-orm/node-postgres");
const otherCore = require("drizzle-orm/pg-core") as typeof import("drizzle-orm/pg-core");

const { db, close } = testDatabase();
afterAll(close);
/** The test database's pool, through the other copy of Drizzle, as the built server's pool may be. */
const pool = (db as Database & { $client: Pool }).$client;
const elsewhere = otherDrizzle.drizzle(pool, { schema, casing: "snake_case" }) as unknown as Database;

describe("allQueries on a transaction from another copy of Drizzle", () => {
  it("is another copy: its transaction is not an instance of this one's class", async () => {
    expect(otherCore.PgTransaction).not.toBe(PgTransaction);
    await elsewhere.transaction(async (tx) => {
      expect(tx instanceof PgTransaction).toBe(false);
    });
  });

  it("runs the queries one after another", async () => {
    const steps: string[] = [];
    const results = await elsewhere.transaction((tx) =>
      allQueries(
        tx,
        [1, 2, 3].map((n) => async () => {
          steps.push(`start ${n}`);
          const { rows } = await tx.execute<{ n: number }>(sql`SELECT pg_sleep(0.01), ${n}::int AS n`);
          steps.push(`end ${n}`);
          return rows[0].n;
        }),
      ),
    );
    expect(results).toEqual([1, 2, 3]);
    expect(steps).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
  });

  it("still runs them at once on the pool", async () => {
    const steps: string[] = [];
    await allQueries(
      elsewhere,
      [1, 2].map((n) => async () => {
        steps.push(`start ${n}`);
        await elsewhere.execute(sql`SELECT pg_sleep(0.01)`);
        steps.push(`end ${n}`);
      }),
    );
    expect(steps.slice(0, 2)).toEqual(["start 1", "start 2"]);
  });
});

describe("booking through a pool made by another copy of Drizzle (the built server)", () => {
  beforeEach(async () => {
    await world(db);
    await createEventType(db, "cy", form());
  });

  it("books without sending a query to the transaction's client while another runs", async () => {
    const target = (await resolveBookingTarget(elsewhere, { username: "cy", slug: "intro" }))!;
    const created = await createBooking(elsewhere, { host: target.host, eventType: target.eventType, start: MON("09:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });
    expect(created.booking.organizerId).toBe("cy");
  });
});
