import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { isLoopback } from "./skydive/providers/config.js";

/**
 * Protects a server that has neither a machine token nor Cumulus ID owners. Such a server trusts
 * whoever can reach it, so "whoever" has to mean the person at this computer:
 *
 *   - not another web page: a browser reaches localhost from any site, and a `text/plain` POST
 *     needs no CORS preflight, so a cross-origin request is refused;
 *   - not a rebound DNS name: the Host must be localhost or a literal address;
 *   - not another machine: the connection must come over loopback.
 *
 * `ARCHITECT_OPEN_NETWORK=1` drops the last two for a deliberately open server on a trusted
 * network. Cross-origin pages are refused either way.
 *
 * Returns why the request is refused, or undefined when it may proceed.
 */
export function openRequestProblem(
  req: Pick<IncomingMessage, "headers"> & { socket: { remoteAddress?: string } },
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const host = req.headers.host ?? "";
  const origin = req.headers.origin;
  if (origin !== undefined && !sameOrigin(origin, host)) return "cross-origin requests need ARCHITECT_API_TOKEN";
  if (origin === undefined && req.headers["sec-fetch-site"] === "cross-site") return "cross-origin requests need ARCHITECT_API_TOKEN";
  if (env.ARCHITECT_OPEN_NETWORK === "1") return undefined;
  if (!isLoopbackAddress(req.socket.remoteAddress ?? "")) {
    return "without ARCHITECT_API_TOKEN the API answers only this computer";
  }
  if (host && !isLocalName(host)) return "without ARCHITECT_API_TOKEN the API answers only to localhost";
  return undefined;
}

export function isLoopbackAddress(address: string): boolean {
  return isIP(address) !== 0 && isLoopback(address);
}

/** The page's own server, or a browser extension (which the person installed and granted this host). */
function sameOrigin(origin: string, host: string): boolean {
  if (/^(chrome|moz|safari-web)-extension:\/\//.test(origin)) return true;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false; // "null": a sandboxed frame or a local file
  }
}

/** A Host header that DNS cannot point somewhere else: localhost or a literal IP address. */
function isLocalName(host: string): boolean {
  const close = host.indexOf("]");
  if (host.startsWith("[") && close < 0) return false; // unterminated bracket: not a valid Host
  if (host.startsWith("[") && !/^(:\d*)?$/.test(host.slice(close + 1))) return false; // "[::1]evil.com": junk after the bracket
  if (!host.startsWith("[") && !/^[^:]*(:\d*)?$/.test(host)) return false; // "localhost:80:x", "localhost:abc": malformed port
  const name = (host.startsWith("[") ? host.slice(1, close) : host.split(":")[0]!).toLowerCase().replace(/\.$/, "");
  return name === "localhost" || name.endsWith(".localhost") || isIP(name) !== 0;
}
