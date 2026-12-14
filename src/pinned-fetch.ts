/**
 * An http(s) request that checks the address it actually connects to. Checking a name first and then
 * calling fetch() resolves it twice, so a name that answers with a public address the first time and a
 * private one the second (DNS rebinding) would get through. Here the check is part of the connection.
 *
 * Node only: the Cloudflare Worker has no private network behind it and uses fetch().
 */
import { lookup } from "node:dns/promises";

export interface PinnedInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal | null;
}

export interface Resolved {
  address: string;
  family: number;
}

/** Headers that frame the message or name the host; the transport sets these, never the caller. */
const FRAMING = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "expect", "te", "trailer"]);

export async function pinnedFetch(
  url: URL,
  init: PinnedInit,
  blocked: (address: string) => boolean,
  resolve: (host: string) => Promise<Resolved[]> = (host) => lookup(host, { all: true, verbatim: true }),
): Promise<Response> {
  const [{ request }, zlib, { pipeline, Readable }] = await Promise.all([
    url.protocol === "https:" ? import("node:https") : import("node:http"),
    import("node:zlib"),
    import("node:stream"),
  ]);
  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { accept: "*/*", "accept-encoding": "gzip, deflate, br", "user-agent": "node" };
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    if (!FRAMING.has(name.toLowerCase())) headers[name.toLowerCase()] = String(value);
  }
  const body = init.body === undefined ? undefined : new TextEncoder().encode(String(init.body));
  if (body || method === "POST" || method === "PUT" || method === "PATCH") headers["content-length"] = String(body?.byteLength ?? 0);

  return new Promise<Response>((done, fail) => {
    const req = request(url, {
      method,
      headers,
      signal: init.signal ?? undefined,
      agent: false, // a fresh connection, so every request goes through the check below
      lookup: (host, options, callback) => {
        resolve(host).then((found) => {
          if (!found.length || found.some((a) => blocked(a.address))) {
            return callback(new Error(`host ${host} is not allowed`), "", 0);
          }
          if (options.all) (callback as unknown as (err: null, all: Resolved[]) => void)(null, found);
          else callback(null, found[0]!.address, found[0]!.family);
        }, (err) => callback(err, "", 0));
      },
    });
    req.on("error", fail);
    req.on("response", (res) => {
      try {
        const status = res.statusCode ?? 0;
        const answer = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) answer.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
        const empty = method === "HEAD" || status === 204 || status === 205 || status === 304;
        let stream: import("node:stream").Readable = res;
        const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
        const decoder = empty ? undefined
          : encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip()
          : encoding === "deflate" ? zlib.createInflate()
          : encoding === "br" ? zlib.createBrotliDecompress()
          : undefined;
        // pipeline() also closes the connection when the reader stops early.
        if (decoder) stream = pipeline(res, decoder, () => {});
        if (empty) res.resume();
        done(new Response(empty ? null : (Readable.toWeb(stream) as unknown as ReadableStream), { status, statusText: res.statusMessage, headers: answer }));
      } catch (err) {
        req.destroy();
        fail(err);
      }
    });
    req.end(body);
  });
}
