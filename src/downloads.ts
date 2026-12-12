/**
 * Public downloads (Architect Desktop builds) from the R2 bucket bound as DOWNLOADS.
 *
 *   GET  /download                                     JSON list of files, newest first
 *   GET  /download/<file>                              the file (attachment)
 *   POST /v1/downloads/<file>/uploads                  start a multipart upload  -> { uploadId }
 *   PUT  /v1/downloads/<file>/uploads/<id>/<part>      upload one part (body)    -> { partNumber, etag }
 *   POST /v1/downloads/<file>/uploads/<id>/complete    { parts: [{ partNumber, etag }] }
 *
 * Uploads go in parts so a large build survives a slow or flaky connection; the /v1 routes
 * sit behind the API token like the rest of the API.
 */

/** The part of the R2 bucket API this module uses. */
export interface DownloadBucket {
  get(key: string, opts?: { range?: { offset: number; length: number } }): Promise<{ body: ReadableStream; size: number; httpEtag: string; uploaded: Date } | null>;
  head(key: string): Promise<{ size: number; httpEtag: string } | null>;
  list(opts?: { limit?: number; cursor?: string }): Promise<{
    objects: Array<{ key: string; size: number; uploaded: Date }>;
    truncated?: boolean;
    cursor?: string;
  }>;
  createMultipartUpload(key: string, opts?: { httpMetadata?: { contentType?: string } }): Promise<{ uploadId: string }>;
  resumeMultipartUpload(
    key: string,
    uploadId: string,
  ): {
    uploadPart(partNumber: number, body: ReadableStream | ArrayBuffer): Promise<{ partNumber: number; etag: string }>;
    complete(parts: Array<{ partNumber: number; etag: string }>): Promise<unknown>;
  };
}

/** At most this many pages of 1,000 keys are read for the list. */
const LIST_PAGES = 10;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const TYPES: Record<string, string> = {
  zip: "application/zip",
  dmg: "application/x-apple-diskimage",
  gz: "application/gzip",
  exe: "application/vnd.microsoft.portable-executable",
  apk: "application/vnd.android.package-archive",
};
const typeOf = (name: string) => TYPES[name.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";

/** Percent-decode a path part; a malformed one becomes "%", which no file name matches. */
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return "%";
  }
}

/** GET /download and /download/<file>; returns undefined for other paths. */
export async function publicDownload(req: Request, bucket: DownloadBucket | undefined): Promise<Response | undefined> {
  const url = new URL(req.url);
  if (url.pathname !== "/download" && !url.pathname.startsWith("/download/")) return undefined;
  if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "GET only" });
  if (!bucket) return json(503, { error: "Downloads are not configured." });
  const name = decodePart(url.pathname.slice("/download/".length));
  if (url.pathname === "/download" || !name) {
    // The bucket lists keys alphabetically, so "newest first" needs every key, not the first page.
    const objects: Array<{ key: string; size: number; uploaded: Date }> = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIST_PAGES; page++) {
      const res = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
      objects.push(...res.objects);
      if (!res.truncated || !res.cursor) break;
      cursor = res.cursor;
    }
    const files = objects
      .filter((o) => FILE.test(o.key))
      .sort((a, b) => +new Date(b.uploaded) - +new Date(a.uploaded))
      .slice(0, 100)
      .map((o) => ({ name: o.key, size: o.size, uploaded: new Date(o.uploaded).toISOString(), url: `/download/${encodeURIComponent(o.key)}` }));
    // A person opening /download in a browser gets a page; the app (Accept: */*) gets JSON.
    if (/\btext\/html\b/.test(req.headers.get("accept") ?? "")) return downloadPage(files);
    return json(200, { files });
  }
  if (!FILE.test(name)) return json(400, { error: "bad file name" });
  const meta = await bucket.head(name);
  if (!meta) return json(404, { error: "no such download" });
  const headers: Record<string, string> = {
    "content-type": typeOf(name),
    "content-disposition": `attachment; filename="${name}"`,
    etag: meta.httpEtag,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=300",
  };
  // Byte ranges, so an interrupted download on a slow connection can resume.
  // A resume of a file that has since been replaced gets the whole new file, not a piece of it.
  const ifRange = req.headers.get("if-range");
  const range = byteRange(ifRange && ifRange !== meta.httpEtag ? null : req.headers.get("range"), meta.size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${meta.size}` } });
  if (range) {
    const { offset, length } = range;
    const part = req.method === "HEAD" ? null : await bucket.get(name, { range: { offset, length } });
    return new Response(part?.body ?? null, {
      status: 206,
      headers: { ...headers, "content-length": String(length), "content-range": `bytes ${offset}-${offset + length - 1}/${meta.size}` },
    });
  }
  const obj = req.method === "HEAD" ? null : await bucket.get(name);
  if (req.method !== "HEAD" && !obj) return json(404, { error: "no such download" });
  return new Response(obj?.body ?? null, { headers: { ...headers, "content-length": String(meta.size) } });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PLATFORM: Array<[RegExp, string]> = [
  [/-win32-x64\.(zip|exe)$/, "Windows (64-bit)"],
  [/-darwin-(arm64|x64)\.(zip|dmg)$/, "macOS"],
  [/-linux-x64\.(zip|gz|AppImage)$/, "Linux"],
  [/\.apk$/, "Android"],
];
const platformOf = (name: string) => PLATFORM.find(([re]) => re.test(name))?.[1] ?? "Download";
const versionOf = (name: string) => name.match(/-(\d+\.\d+\.\d+)(?=[-.])/)?.[1];

/** The download page: the newest build per platform first, older builds below. No scripts. */
export function downloadPage(files: Array<{ name: string; size: number; uploaded: string; url: string }>): Response {
  const seen = new Set<string>();
  const latest = files.filter((f) => !seen.has(platformOf(f.name)) && seen.add(platformOf(f.name)));
  const older = files.filter((f) => !latest.includes(f));
  const android = files.some((f) => platformOf(f.name) === "Android");
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`;
  const row = (f: (typeof files)[number], primary: boolean) =>
    `<li><a class="${primary ? "get" : "old"}" href="${esc(f.url)}">${primary ? `Download for ${esc(platformOf(f.name))}` : esc(f.name)}</a>` +
    `<span>${versionOf(f.name) ? `Version ${esc(versionOf(f.name)!)} · ` : ""}${mb(f.size)} · ${esc(f.uploaded.slice(0, 10))}</span></li>`;
  const body = files.length
    ? `<ul>${latest.map((f) => row(f, true)).join("")}</ul>${older.length ? `<h2>Earlier versions</h2><ul>${older.map((f) => row(f, false)).join("")}</ul>` : ""}`
    : `<p>No builds are available right now. Use Architect in your browser at <a href="/">rchtch.app</a>.</p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Download Architect</title><meta name="description" content="Download Architect, Infinitum's coding agent, for your computer${android ? " and Android phone" : ""}.">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>:root{--ink:#111;--paper:#fff;--muted:#666;--line:#ddd}@media (prefers-color-scheme:dark){:root{--ink:#eee;--paper:#111;--muted:#999;--line:#333}}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 'Helvetica Neue',Helvetica,Arial,sans-serif}main{max-width:640px;margin:0 auto;padding:56px 16px}
h1{font-weight:400;font-size:clamp(30px,6vw,44px);letter-spacing:-.06em;line-height:1.05;margin:0 0 8px}h2{font-weight:400;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:36px 0 8px}
p{color:var(--muted);margin:0 0 28px}ul{list-style:none;padding:0;margin:0}li{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline;padding:12px 0;border-top:1px solid var(--line)}
a{color:inherit}a.get{background:var(--ink);color:var(--paper);text-decoration:none;padding:10px 18px}li span{color:var(--muted);font-size:13px}footer{margin-top:40px;font-size:13px;color:var(--muted)}</style></head>
<body><main><h1>:\\ARCHITECT\\</h1><p>Infinitum's coding agent on your computer: it works in your project folders, signs in with Cumulus ID, and runs the free model out of the box.${android ? " The Android app brings your sessions to your phone." : ""}</p>
${body}<footer><a href="/">Use Architect in the browser</a> · <a href="/privacy.html">Privacy</a></footer></main></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "cache-control": "public, max-age=60",
      vary: "accept",
    },
  });
}

/** A single `bytes=` range against a file of `size` bytes: undefined for none, "invalid" when unsatisfiable. */
export function byteRange(header: string | null, size: number): { offset: number; length: number } | "invalid" | undefined {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return undefined; // absent, multi-range or malformed: send the whole file
  let start: number, end: number;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; } // suffix: the last n bytes
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start >= size || end < start) return "invalid";
  return { offset: start, length: end - start + 1 };
}

/** The token-protected multipart upload routes under /v1/downloads; undefined for other paths. */
export async function uploadDownload(req: Request, bucket: DownloadBucket | undefined): Promise<Response | undefined> {
  const m = new URL(req.url).pathname.match(/^\/v1\/downloads\/([^/]+)\/uploads(?:\/([^/]+)(?:\/(\d+|complete))?)?$/);
  if (!m) return undefined;
  if (!bucket) return json(503, { error: "Downloads are not configured." });
  const name = decodePart(m[1]!);
  if (!FILE.test(name)) return json(400, { error: "bad file name" });
  const [, , id, step] = m;
  if (!id && req.method === "POST") {
    const up = await bucket.createMultipartUpload(name, { httpMetadata: { contentType: typeOf(name) } });
    return json(201, { uploadId: up.uploadId });
  }
  if (id && step && /^\d+$/.test(step) && req.method === "PUT") {
    const part = Number(step);
    if (part < 1 || part > 10_000) return json(400, { error: "part must be 1-10000" });
    const done = await bucket.resumeMultipartUpload(name, decodePart(id)).uploadPart(part, await req.arrayBuffer());
    return json(200, { partNumber: done.partNumber, etag: done.etag });
  }
  if (id && step === "complete" && req.method === "POST") {
    const body = (await req.json().catch(() => null)) as { parts?: unknown } | null;
    const parts = body && typeof body === "object" ? body.parts : undefined;
    if (!Array.isArray(parts) || !parts.length) return json(400, { error: "parts required" });
    const valid = (p: unknown): p is { partNumber: number; etag: string } =>
      !!p && typeof p === "object" && Number.isInteger((p as { partNumber?: unknown }).partNumber) && typeof (p as { etag?: unknown }).etag === "string";
    if (!parts.every(valid)) return json(400, { error: "each part needs a whole partNumber and an etag" });
    await bucket.resumeMultipartUpload(name, decodePart(id)).complete(parts.sort((a, b) => a.partNumber - b.partNumber));
    return json(200, { ok: true, url: `/download/${encodeURIComponent(name)}` });
  }
  return json(405, { error: "method not allowed" });
}
