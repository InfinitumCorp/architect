import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { hostRefusal } from "../agentic.js";
import { truncate } from "../policy.js";
import type { Score } from "../types.js";
import type { Instrument, ToolContext, ToolOutput, ToolSpec } from "./types.js";

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  // Multicast (RFC 1112) and reserved/broadcast (the top of which is 255.255.255.255):
  // never routable public hosts, same rule the search crawler applies (a >= 224).
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    n = n * 256 + value;
  }
  return n >>> 0;
}

function inV4Range(ip: number, base: string, bits: number): boolean {
  const start = ipv4ToInt(base)!;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (start & mask);
}

function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const p = v4[1].split(".").map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s = `${s.slice(0, -v4[1].length)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (parts.length === 1 ? head.length !== 8 : missing < 1) return null;
  const raw = [...head, ...(parts.length === 2 ? Array<string>(missing).fill("0") : []), ...tail];
  if (raw.length !== 8 || raw.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  return raw.map((h) => Number.parseInt(h, 16));
}

function embeddedV4(g: number[], index: number): string {
  return `${g[index] >> 8}.${g[index] & 255}.${g[index + 1] >> 8}.${g[index + 1] & 255}`;
}

/** True for loopback, link-local, private, and IPv4 carried inside IPv6 (mapped, NAT64, 6to4). */
export function isBlockedAddress(address: string): boolean {
  let ip = address.toLowerCase();
  if (isIP(ip) === 6) {
    const g = ipv6Groups(ip);
    if (!g) return true;
    const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
    if (zeros(5) && g[5] === 0xffff) ip = embeddedV4(g, 6);
    else if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) ip = embeddedV4(g, 6);
    else if (g[0] === 0x2002) ip = embeddedV4(g, 1);
    else {
      if (zeros(6)) return true;
      if (g[0] === 0x64 && g[1] === 0xff9b) return true;
      if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true;
      if ((g[0] & 0xfe00) === 0xfc00) return true;
      if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
      if ((g[0] & 0xff00) === 0xff00) return true;
      return false;
    }
  }
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  return BLOCKED_V4.some(([base, bits]) => inV4Range(n, base, bits));
}

function isBlockedName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    name === "metadata.google.internal"
  );
}

/** Refuse non-http(s), credentialed, and private or link-local targets. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("only http(s) URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || isBlockedName(host)) throw new Error(`host ${url.hostname} is not allowed`);
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) throw new Error(`host ${url.hostname} is not allowed`);
  return url;
}

/** Headers that identify the caller; they belong to the host they were written for. */
const CREDENTIAL_HEADER = /auth|cookie|token|key|secret|session/i;

/** Follow redirects by hand, so every hop is checked, with the usual rules for what carries over. */
export async function fetchPublic(start: URL, init: RequestInit, hosts?: Score["hosts"]): Promise<Response> {
  let url = start;
  let method = init.method ?? "GET";
  let body = init.body;
  let headers = Object.entries((init.headers ?? {}) as Record<string, string>);
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { ...init, method, body, headers: Object.fromEntries(headers), redirect: "manual" });
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get("location");
    if (!location) throw new Error("redirect without a location");
    const next = await assertPublicUrl(new URL(location, url).toString());
    // A redirect must not carry the request to a host the run's own lists refuse.
    const refused = hostRefusal({ url: next.toString() }, hosts);
    if (refused) throw new Error(`redirect refused: ${refused}`);
    // As browsers do: 303 (and 301/302 after a POST) continues as a GET without the body.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      headers = headers.filter(([name]) => !/^content-/i.test(name));
    }
    if (next.origin !== url.origin) headers = headers.filter(([name]) => !CREDENTIAL_HEADER.test(name));
    url = next;
  }
  throw new Error("too many redirects");
}

/** The most of a response body read: more is never shown, and an endless stream must not fill memory. */
const MAX_BODY_BYTES = 1_000_000;

/** Read at most `max` bytes of a body as UTF-8 (a character split at the limit is dropped, not mangled). */
export async function readCapped(res: Response, max = MAX_BODY_BYTES): Promise<{ text: string; cut: boolean }> {
  if (!res.body) return { text: "", cut: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), cut: false };
      const room = max - size;
      if (value.byteLength > room) {
        text += decoder.decode(value.subarray(0, room), { stream: true });
        return { text, cut: true };
      }
      size += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Direct API access, for services that have one. Cheaper and more reliable than driving their UI. */
export class HttpInstrument implements Instrument {
  name = "http";
  description = "Direct HTTP requests to public or configured APIs. Prefer this over the browser when an API exists.";

  tools: ToolSpec[] = [
    {
      name: "http_get",
      description: "HTTP GET a URL. Returns status and body (JSON or text).",
      input_schema: {
        type: "object",
        properties: { url: { type: "string" }, headers: { type: "object" } },
        required: ["url"],
      },
      permission: "http.read",
      risk: "read",
    },
    {
      name: "http_send",
      description: "Send an HTTP request with a body (POST, PUT, PATCH or DELETE).",
      input_schema: {
        type: "object",
        properties: {
          method: { type: "string", enum: ["POST", "PUT", "PATCH", "DELETE"] },
          url: { type: "string" },
          headers: { type: "object" },
          body: { type: "string", description: "Request body; JSON as a string" },
        },
        required: ["method", "url"],
      },
      permission: "http.write",
      risk: (input) => (input.method === "DELETE" || input.method === "POST" ? "irreversible" : "write"),
    },
  ];

  async execute(tool: string, input: Record<string, unknown>, ctx?: ToolContext): Promise<ToolOutput> {
    const url = await assertPublicUrl(String(input.url));
    // Host in any spelling (HOST too) is the target's; a caller's Content-Type replaces the default.
    const headers = Object.fromEntries(Object.entries((input.headers ?? {}) as Record<string, string>).filter(([k]) => k.toLowerCase() !== "host"));
    const typed = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
    const res = await fetchPublic(url, {
      method: tool === "http_get" ? "GET" : String(input.method),
      headers: tool === "http_send" && input.body && !typed ? { "content-type": "application/json", ...headers } : headers,
      body: tool === "http_send" ? (input.body as string | undefined) : undefined,
      signal: AbortSignal.timeout(30_000),
    }, ctx?.hosts);
    const { text: body } = await readCapped(res);
    return { text: `HTTP ${res.status} ${res.statusText}\n${truncate(body, 20_000)}`, isError: !res.ok };
  }
}
