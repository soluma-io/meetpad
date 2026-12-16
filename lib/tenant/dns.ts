import { Resolver } from "node:dns/promises";

/**
 * DNS for custom domains (ADR-0023, Stage 7). An organization proves it controls a host by
 * publishing a TXT record `_meetpad-challenge.{host}` with the token MeetPad gave it. Lookups go
 * through a resolver only (the system's, or DOMAIN_DNS_SERVERS): no DNS provider's API.
 */

/** The name of the TXT record that proves a custom domain. */
export const CHALLENGE_LABEL = "_meetpad-challenge";

export const challengeName = (host: string): string => `${CHALLENGE_LABEL}.${host}`;

/** The TXT records at a name, each as its strings (a long record arrives in chunks of 255). */
export type TxtLookup = (name: string) => Promise<string[][]>;

/**
 * What a lookup found: `ok` (a record holds the token), `missing` (no record at the name, or no
 * TXT there), `mismatch` (records, none with the token) or `error` (the lookup failed: a timeout,
 * a server failure). Only `missing` and `mismatch` count against a verified domain: a DNS outage
 * never takes one away.
 */
export type CheckResult = "ok" | "missing" | "mismatch" | "error";

/** Answers that mean "there is no such record", as opposed to "the lookup failed". */
const ABSENT = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN"]);

export async function checkChallenge(lookup: TxtLookup, host: string, token: string): Promise<CheckResult> {
  let records: string[][];
  try {
    records = await lookup(challengeName(host));
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    return code && ABSENT.has(code) ? "missing" : "error";
  }
  if (records.length === 0) return "missing";
  return records.some((chunks) => chunks.join("").trim() === token) ? "ok" : "mismatch";
}

/**
 * TXT lookups through the system's resolver, or through `servers` (IP addresses, optionally with
 * a port). Each query waits at most `timeoutMs` and is tried twice.
 */
export function resolverTxtLookup(servers?: readonly string[], timeoutMs = 3_000): TxtLookup {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 2 });
  if (servers?.length) resolver.setServers([...servers]);
  return (name) => resolver.resolveTxt(name);
}
