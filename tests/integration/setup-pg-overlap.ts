import pg from "pg";
import { afterEach } from "vitest";

/**
 * Fails a test whose code sends a query to a pg client that is still running another one: two
 * queries in `Promise.all` on one transaction (or other single client). pg queues the second; from
 * the third it warns, once per process ("Calling client.query() when the client is already
 * executing a query is deprecated"), and pg@9 will refuse it. Queries on the pool are fine: each
 * takes its own client.
 *
 * The warning alone misses most of it: it needs three queries at once on the client, and only the
 * first one in a process is printed, so a test file that sent one already hides every later one.
 * So the client's `query` is watched as well, and every query sent while another is running or
 * waiting on the same client counts. The warning is still listened for, in case pg sends it from
 * somewhere this does not see.
 */
// Deep enough to reach the app code that sent the query, past pg and Drizzle.
Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 40);
const OVERLAP = /client\.query\(\) when the client is already executing a query/;
const seen: Error[] = [];

process.on("warning", (warning) => {
  if (warning.name === "DeprecationWarning" && OVERLAP.test(warning.message)) seen.push(warning);
});

type ClientState = { _activeQuery?: unknown; _queryQueue?: unknown[]; pipeline?: boolean };
type QueryText = string | { text?: string } | undefined;

const WATCHED = Symbol.for("meetpad.test.pgOverlapWatched");
const proto = pg.Client.prototype as unknown as Record<PropertyKey, unknown> & { query: (this: ClientState, ...args: unknown[]) => unknown };
if (!proto[WATCHED]) {
  proto[WATCHED] = true;
  const query = proto.query;
  proto.query = function (this: ClientState, ...args: unknown[]) {
    if (!this.pipeline && (this._activeQuery || this._queryQueue?.length)) {
      const config = args[0] as QueryText;
      const text = typeof config === "string" ? config : config?.text;
      seen.push(new Error(`query sent while the client was running another: ${String(text).slice(0, 160)}`));
    }
    return query.apply(this, args);
  };
}

afterEach(() => {
  const found = seen.splice(0);
  if (found.length) {
    throw new Error(
      `A query was sent to a pg client already running one, ${found.length} time(s) (queries in Promise.all on one transaction?).\n${found[0].stack ?? found[0].message}`,
    );
  }
});
