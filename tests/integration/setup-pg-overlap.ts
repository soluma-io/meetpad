import { afterEach } from "vitest";

/**
 * Fails a test whose code sends a query to a pg client that is still running another one: two
 * queries in `Promise.all` on one transaction (or other single client). pg queues the second and
 * warns once per process ("Calling client.query() when the client is already executing a query
 * is deprecated"); pg@9 will refuse it. Queries on the pool are fine: each takes its own client.
 */
// Deep enough to reach the app code that sent the query, past pg and Drizzle.
Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 40);
const OVERLAP = /client\.query\(\) when the client is already executing a query/;
const seen: Error[] = [];

process.on("warning", (warning) => {
  if (warning.name === "DeprecationWarning" && OVERLAP.test(warning.message)) seen.push(warning);
});

afterEach(() => {
  const found = seen.splice(0);
  if (found.length) {
    throw new Error(`A query was sent to a pg client already running one (queries in Promise.all on one transaction?).\n${found[0].stack ?? found[0].message}`);
  }
});
