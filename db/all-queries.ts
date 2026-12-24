import { is } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { DbOrTx } from "./client";

type Results<T extends readonly (() => unknown)[]> = { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };

/**
 * Runs `queries` (each a function that starts one) at once on the pool, where each takes its own
 * connection, and one after another on a transaction: a transaction is one connection, and pg
 * queues a query sent while another runs there (deprecated; pg@9 refuses it).
 *
 * `is`, not `instanceof`: the production build bundles Drizzle more than once (route handlers,
 * pages, instrumentation), while the pool and its Drizzle instance are made once per process. A
 * transaction then comes from another copy's class, which `instanceof` does not recognize; `is`
 * compares Drizzle's own class names, so every copy's transaction counts.
 */
export async function allQueries<const T extends readonly (() => unknown)[]>(db: DbOrTx, queries: T): Promise<Results<T>> {
  if (!is(db, PgTransaction)) return (await Promise.all(queries.map((query) => query()))) as Results<T>;
  const results: unknown[] = [];
  for (const query of queries) results.push(await query());
  return results as Results<T>;
}
