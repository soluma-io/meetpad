import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NAMESPACES } from "./config";
import { SOURCE } from "./messages";
import { hasServerText, translateServerText, type ServerTextTable } from "./server-text";
import { collectOutgoingText, collectServerText } from "./testing";

// Every sentence a server module can hand to the UI must be cataloged under some namespace's
// `server` subtree (or listed with its file in server-text-ignore.json). I18N-002.
const PATTERNS = ["features/**/schemas.ts", "features/**/responses.ts", "features/**/server/*.ts", "app/**/actions.ts", "lib/actions.ts"];

function files(): string[] {
  const out = new Set<string>();
  for (const pattern of PATTERNS) for (const file of globSync(pattern)) if (!file.endsWith(".test.ts")) out.add(file);
  return [...out].sort();
}

function catalog(): ServerTextTable {
  const table: ServerTextTable = { exact: {}, patterns: [] };
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      if (/\{[A-Za-z_]\w*\}/.test(value)) table.patterns.push({ source: value, target: value });
      else table.exact[value] = value;
    } else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v);
  };
  for (const ns of NAMESPACES) walk((SOURCE.en[ns] as { server?: unknown }).server);
  return table;
}

describe("server text coverage", () => {
  it("finds the server modules", () => expect(files().length).toBeGreaterThan(20));

  it("catalogs every sentence in every server module", () => {
    const table = catalog();
    const missing: string[] = [];
    for (const file of files()) {
      for (const { text, line } of collectServerText(file)) {
        if (!hasServerText(table, text)) missing.push(`${file}:${line}  ${JSON.stringify(text)}`);
      }
    }
    expect(missing, `Not cataloged and not ignored:\n${missing.join("\n")}`).toEqual([]);
  });
});

// What a reader gets outside the app's pages: a mail, a calendar event, a text message. The code that
// builds it words it in the reader's language from the catalogs, so fixed English there is a German
// reader's English. A catalog entry doesn't excuse it (the server table translates pages, not mail),
// and neither does a TRACKED GAP: only an ignore entry that says why no reader sees the words.
// Mails are found by their shape, so a new one is checked without being listed here.
const OUTGOING_ROOTS = [
  // The event MeetPad writes into a host's own calendar, and each provider's body for it.
  "features/calendars/server/sync.ts#eventInput",
  "lib/integrations/google.ts#eventBody",
  "lib/integrations/microsoft.ts#eventBody",
  "lib/integrations/caldav.ts#toIcs",
  // The invitation attached to a mail or downloaded from the booking page.
  "features/bookings/server/notifications.ts#bookingIcs",
  // A workflow's text message.
  "features/workflows/steps/sms.ts#runSmsStep",
];

function codeFiles(): string[] {
  return ["app", "features", "lib", "jobs"]
    .flatMap((dir) => globSync(`${dir}/**/*.{ts,tsx}`))
    .filter((file) => !/\.(test|spec)\.tsx?$/.test(file) && !file.includes("/fixtures/") && readFileSync(file, "utf8").includes("template:"))
    .sort();
}

describe("outgoing text in the reader's language", () => {
  it("finds the mails", () => {
    const files = codeFiles();
    for (const file of ["features/bookings/server/notifications.ts", "features/workflows/steps/email.ts", "features/bookings/server/public-actions.ts"]) expect(files).toContain(file);
  });

  it("has no fixed English in a mail, a calendar event or a text message", () => {
    const found = collectOutgoingText(codeFiles(), OUTGOING_ROOTS).map(({ file, line, text }) => `${file}:${line}  ${JSON.stringify(text)}`);
    expect(found, `Fixed English a reader in another language gets (word it with translator(locale, …), or list it in server-text-ignore.json with why no reader sees it):\n${found.join("\n")}`).toEqual([]);
  });
});

// Zod's own messages, for the schemas that give none of their own: each shape must reach German.
describe("Zod default messages in German", () => {
  const first = (schema: z.ZodType, value: unknown) => {
    const result = schema.safeParse(value);
    if (result.success) throw new Error("expected a failure");
    return result.error.issues[0].message;
  };
  const cases: [string, z.ZodType, unknown][] = [
    ["string max", z.string().max(3), "abcdef"],
    ["string min", z.string().min(3), "a"],
    ["array max", z.array(z.string()).max(1), ["a", "b"]],
    ["array min", z.array(z.string()).min(2), ["a"]],
    ["number max", z.number().max(5), 9],
    ["number min", z.number().min(5), 1],
    ["email", z.string().email(), "nope"],
    ["url", z.string().url(), "nope"],
    ["enum", z.enum(["a", "b"]), "c"],
    ["type", z.string(), 5],
  ];
  it.each(cases)("%s", (_name, schema, value) => {
    const english = first(schema, value);
    const german = translateServerText(english, "de");
    expect(german, english).not.toBe(english);
  });
});
