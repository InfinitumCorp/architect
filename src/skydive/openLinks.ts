/**
 * URL rules for the `open` command. No DNS, network calls or application lookup.
 * Ported from walidboulanouar/freefall src/freefall/open_links.py (MIT);
 * instant_link uses the IANA TLD table in tlds.ts.
 */

import { TLDS } from './tlds.js';

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
export const REFUSED = 'open_scheme_refused: use an HTTP or HTTPS link or a mailto draft';
export const INVALID = 'open_invalid_url: check the address and encode spaces as %20';

const isPrintable = (s: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cn}]/u.test(s);

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Plain app and folder names resolve on the client; only explicit schemes are checked. */
export function linkError(nameIn: string): string | null {
  const name = nameIn.trim();
  if (!SCHEME.test(name)) return null;
  const scheme = name.slice(0, name.indexOf(':')).toLowerCase();
  if (!['http', 'https', 'mailto'].includes(scheme)) return REFUSED;
  if (/[\s\\"<>]|%(?![0-9a-fA-F]{2})/.test(name) || !isPrintable(safeDecode(name))) return INVALID;
  if (scheme === 'mailto') {
    const rest = name.slice(7);
    if (rest.startsWith('//') || name.includes('#')) return INVALID;
    const q = rest.indexOf('?');
    const path = q >= 0 ? rest.slice(0, q) : rest;
    const query = q >= 0 ? rest.slice(q + 1) : '';
    if (!/^[^@/:,;?&%]+@[\w.-]+$/.test(path)) return INVALID;
    if (query) {
      for (const field of query.split('&')) {
        const key = field.split('=')[0].toLowerCase();
        if (!['subject', 'body'].includes(key) || !field.includes('=')) return INVALID;
      }
    }
    return null;
  }
  let url: URL;
  try {
    url = new URL(name);
  } catch {
    return INVALID;
  }
  const authority = name.slice(name.indexOf('//') + 2).split(/[/?#]/)[0];
  if (!url.hostname || authority.includes('@') || authority.includes('%') || authority.endsWith(':')) return INVALID;
  if (url.port === '0') return INVALID;
  return null;
}

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * Recognize explicit schemes even when invalid, so the planner never retries them.
 * A bare name becomes an https link only when it parses as a host whose TLD is
 * real (IANA root zone): "budget.csv" or "Notes" stay names for the client.
 */
export function instantLink(name: string): string | null {
  const host = name.split(/[/#?]/, 1)[0];
  const colon = host.indexOf(':');
  const domain = colon >= 0 ? host.slice(0, colon) : host;
  const port = colon >= 0 ? host.slice(colon + 1) : '';
  const low = domain.toLowerCase();
  const dots = (domain.match(/\./g) ?? []).length;
  let local = ['com.', 'org.', 'net.', 'io.'].some((p) => low.startsWith(p)) && dots >= 2;
  local ||= ['.app', '.exe', '.txt', '.md', '.pdf', '.docx', '.xlsx'].some((x) => low.endsWith(x));
  const real = TLDS.has(low.slice(low.lastIndexOf('.') + 1));
  if (!local && real && DOMAIN.test(domain) && (!port || /^\d+$/.test(port))) return 'https://' + name;
  if (SCHEME.test(name)) return name;
  return null;
}
