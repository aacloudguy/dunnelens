/**
 * What to tell the reader when an action fails: the server's own message when it gave one
 * (they are written for readers), else the fallback. Bare status lines and network errors
 * ("Request failed with status 500", "Failed to fetch") are not shown.
 */
export function errorMessage(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message.trim() : '';
  if (!msg || /^Request failed with status/.test(msg) || /^(Failed to fetch|Load failed|NetworkError)/i.test(msg)) {
    return fallback;
  }
  return msg;
}
