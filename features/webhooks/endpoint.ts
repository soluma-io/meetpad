/**
 * Whether the endpoint typed on a webhook's page is the one saved. The server stores a URL in its own
 * form (checkWebhookUrl: a trailing slash, the host in lower case, no :443), so both are compared that
 * way; otherwise a saved page would still count as changed. Pure: the client form uses it.
 */
export function isSavedEndpoint(typed: string, saved: string): boolean {
  const mine = written(typed);
  return mine !== null && mine === written(saved);
}

function written(url: string): string | null {
  try {
    return new URL(url.trim()).toString();
  } catch {
    return null;
  }
}
