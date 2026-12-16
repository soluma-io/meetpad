/**
 * The From header of an outgoing email. On a server with one organization it is SMTP_FROM, or a
 * workflow step's sender name with SMTP_FROM's address. On a server with several (ADR-0023) every
 * organization shares that address, so a name always says whose mail it is and through which
 * app: `"Acme via MeetPad"`, and a step's own name becomes `"Acme Support via MeetPad"`, so an
 * organization can't send as a bare "PayPal" from the server's address. The one exception is an
 * organization whose name is the sender name's own brand (organization "Soluma", sender "Soluma
 * Meet"): its mail keeps the plain sender. Organization names are set only by the platform (its API
 * and the CLI), never by an organization's own admins.
 */

/** The app's name in a From header when the sender address carries no display name. */
export const DEFAULT_SENDER_APP = "MeetPad";

const NAME_MAX = 64;

/**
 * `name` made safe inside a quoted display name: no quotes, backslashes or angle brackets, control
 * characters (line breaks among them) turned into spaces, whitespace collapsed, at most 64 characters.
 */
export function headerSafeName(name: string): string {
  return (
    name
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/["\\<>]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, NAME_MAX)
      .trim()
  );
}

/** The address of `Name <address>` or of a bare address. */
export function addressOf(from: string): string {
  return (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim();
}

/** The display name of `Name <address>` (quotes removed); undefined for a bare address. */
export function displayNameOf(from: string): string | undefined {
  const match = /^(.*?)<[^<>]+>\s*$/.exec(from);
  const name = match?.[1].trim().replace(/^"(.*)"$/, "$1").trim();
  return name || undefined;
}

/** `"name" <address of from>`; `from` as it is when the safe name comes out empty. */
function withDisplayName(from: string, name: string): string {
  const safe = headerSafeName(name);
  return safe ? `"${safe}" <${addressOf(from)}>` : from;
}

export type SenderInput = {
  /** The configured sender: SMTP_FROM, or an organization's own SMTP sender. */
  from: string;
  /** A workflow step's sender name. */
  fromName?: string;
  /** Set on a server with several organizations. */
  multiTenant?: boolean;
  /** The organization's name, on a server with several, when it sends through the shared SMTP. */
  organizationName?: string;
};

/**
 * Whether `organizationName` is the brand of the configured sender name: the same name, or its
 * first whole words ("Soluma" of "Soluma Meet"), ignoring case. The platform's own organization
 * then sends as the plain sender, not as "Soluma via Soluma Meet".
 */
function isSenderBrand(organizationName: string, senderName: string): boolean {
  const org = organizationName.toLowerCase();
  const sender = senderName.toLowerCase();
  return sender === org || sender.startsWith(`${org} `);
}

export function fromHeader({ from, fromName, multiTenant, organizationName }: SenderInput): string {
  if (!multiTenant) return fromName ? withDisplayName(from, fromName) : from;
  const configured = headerSafeName(displayNameOf(from) ?? "");
  const app = configured || DEFAULT_SENDER_APP;
  const step = headerSafeName(fromName ?? "");
  const org = headerSafeName(organizationName ?? "");
  // Only the organization's own name, never a workflow step's, may drop the "via".
  if (!step && org && configured && isSenderBrand(org, configured)) return from;
  const name = step || org;
  return name ? `"${name} via ${app}" <${addressOf(from)}>` : from;
}
