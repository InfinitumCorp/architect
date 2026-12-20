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

/** Length in UTF-8 octets of the percent-decoded text (RFC 5321 limits are in octets, not UTF-16 units). */
const octets = (s: string) => new TextEncoder().encode(safeDecode(s)).length;

/** DNS limits: labels up to 63 chars, whole name up to 253 (excluding a trailing dot). */
const tooLongHost = (host: string) => {
  const h = host.replace(/\.$/, '');
  return h.length > 253 || h.split('.').some((l) => l.length > 63);
};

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
    // Percent-escapes must form valid UTF-8; otherwise mail clients render mojibake or drop the field.
    try {
      decodeURIComponent(rest);
    } catch {
      return INVALID;
    }
    const q = rest.indexOf('?');
    const path = q >= 0 ? rest.slice(0, q) : rest;
    const query = q >= 0 ? rest.slice(q + 1) : '';
    if (!/^[^@/:,;?&%()\[\]]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/.test(path)) return INVALID;
    if (/(@|\.)-|-(\.|$)/.test(path.slice(path.indexOf('@')))) return INVALID;
    // Unquoted local parts cannot start/end with a dot or contain consecutive dots (RFC 5322).
    if (/^\.|\.\.|\.@/.test(path.slice(0, path.indexOf('@') + 1))) return INVALID;
    // RFC 5321: local part is at most 64 octets.
    if (octets(path.slice(0, path.indexOf('@'))) > 64) return INVALID;
    if (tooLongHost(path.slice(path.indexOf('@') + 1))) return INVALID;
    // RFC 3696: the top-level label cannot be all-numeric (that would be an IP literal, which needs brackets).
    if (/(^|\.)\d+$/.test(path.slice(path.indexOf('@') + 1))) return INVALID;
    // RFC 5321: a forward-path is at most 256 octets including angle brackets, so the address is at most 254.
    if (octets(path) > 254) return INVALID;
    if (q >= 0 && !query) return INVALID; // dangling `?` with no header field
    if (query) {
      const seen = new Set<string>();
      for (const field of query.split('&')) {
        const key = field.split('=')[0].toLowerCase();
        if (!['subject', 'body'].includes(key) || !field.includes('=')) return INVALID;
        // A repeated header is ambiguous across mail clients (first wins vs. last wins).
        if (seen.has(key)) return INVALID;
        seen.add(key);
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
  // Authority starts right after the scheme and any slashes (WHATWG accepts `https:host` and `http:///host`).
  const authority = name.slice(name.indexOf(':') + 1).replace(/^\/*/, '').split(/[/?#]/)[0];
  if (!url.hostname || authority.includes('@') || authority.includes('%') || authority.endsWith(':')) return INVALID;
  if (url.port === '0') return INVALID;
  // Empty labels (`http://a..b`, `http://.a`) are never resolvable; one trailing dot (FQDN) is fine.
  if (!url.hostname.startsWith('[') && /^$|^\.|\.\.|\.$/.test(url.hostname.replace(/\.$/, ''))) return INVALID;
  // Labels cannot start or end with a hyphen (RFC 1123).
  if (!url.hostname.startsWith('[') && /(^|\.)-|-(\.|$)/.test(url.hostname)) return INVALID;
  if (!url.hostname.startsWith('[') && tooLongHost(url.hostname)) return INVALID;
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
