/** Treat an address without a scheme as a website, so "example.com" does not become a relative link. */
export function normalizeHref(address: string): string {
  const value = address.trim();
  return /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(value) ? value : `https://${value}`;
}
