/**
 * Returns the URL if it is an absolute http(s) URL, otherwise undefined. Use for any
 * href built from data that came from the network or an imported document, so a
 * `javascript:` or `data:` URL can never become a clickable link.
 */
export function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}
