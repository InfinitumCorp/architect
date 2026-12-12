import { describe, expect, it } from "vitest";
import { byteRange, downloadPage, publicDownload, uploadDownload, type DownloadBucket } from "../src/downloads.js";

function fakeBucket() {
  const objects = new Map<string, { data: Uint8Array; uploaded: Date }>();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  const bucket: DownloadBucket = {
    async get(key, opts) {
      const o = objects.get(key);
      if (!o) return null;
      const data = opts?.range ? o.data.slice(opts.range.offset, opts.range.offset + opts.range.length) : o.data;
      return { body: new Response(data).body!, size: o.data.length, httpEtag: '"e"', uploaded: o.uploaded };
    },
    async head(key) {
      const o = objects.get(key);
      return o ? { size: o.data.length, httpEtag: '"e"' } : null;
    },
    async list() {
      return { objects: [...objects].map(([key, o]) => ({ key, size: o.data.length, uploaded: o.uploaded })) };
    },
    async createMultipartUpload(key) {
      const uploadId = `u${uploads.size + 1}`;
      uploads.set(uploadId, { key, parts: new Map() });
      return { uploadId };
    },
    resumeMultipartUpload(key, uploadId) {
      const up = uploads.get(uploadId)!;
      return {
        async uploadPart(partNumber, body) {
          up.parts.set(partNumber, new Uint8Array(body as ArrayBuffer));
          return { partNumber, etag: `p${partNumber}` };
        },
        async complete(parts) {
          const chunks = parts.map((p) => up.parts.get(p.partNumber)!);
          const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
          let at = 0;
          for (const c of chunks) all.set(c, (at += c.length) - c.length);
          objects.set(key, { data: all, uploaded: new Date() });
        },
      };
    },
  };
  return bucket;
}

const at = (path: string, init?: RequestInit) => new Request(`https://rchtch.app${path}`, init);

describe("desktop downloads", () => {
  it("uploads in parts and serves the joined file publicly", async () => {
    const bucket = fakeBucket();
    const start = await uploadDownload(at("/v1/downloads/App-1.zip/uploads", { method: "POST" }), bucket);
    const { uploadId } = (await start!.json()) as { uploadId: string };
    const parts = [];
    for (const [i, text] of ["hello ", "world"].entries()) {
      const r = await uploadDownload(at(`/v1/downloads/App-1.zip/uploads/${uploadId}/${i + 1}`, { method: "PUT", body: text }), bucket);
      parts.push(await r!.json());
    }
    const done = await uploadDownload(at(`/v1/downloads/App-1.zip/uploads/${uploadId}/complete`, { method: "POST", body: JSON.stringify({ parts }) }), bucket);
    expect(await done!.json()).toEqual({ ok: true, url: "/download/App-1.zip" });
    // A malformed completion body is a 400, not an exception out of the Worker.
    for (const body of ["{nope", JSON.stringify({ parts: [null] }), JSON.stringify({ parts: [{ partNumber: "1", etag: "x" }] })]) {
      const bad = await uploadDownload(at(`/v1/downloads/App-1.zip/uploads/${uploadId}/complete`, { method: "POST", body }), bucket);
      expect(bad!.status).toBe(400);
    }

    const file = (await publicDownload(at("/download/App-1.zip"), bucket))!;
    expect(file.headers.get("content-disposition")).toContain('filename="App-1.zip"');
    expect(file.headers.get("content-type")).toBe("application/zip");
    expect(await file.text()).toBe("hello world");
    // Resuming: byte ranges come back as 206 with the right slice.
    const part = (await publicDownload(at("/download/App-1.zip", { headers: { range: "bytes=6-" } }), bucket))!;
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 6-10/11");
    expect(await part.text()).toBe("world");
    const tail = (await publicDownload(at("/download/App-1.zip", { headers: { range: "bytes=-3" } }), bucket))!;
    expect(await tail.text()).toBe("rld");
    expect((await publicDownload(at("/download/App-1.zip", { headers: { range: "bytes=50-" } }), bucket))!.status).toBe(416);
    const list = (await (await publicDownload(at("/download"), bucket))!.json()) as { files: Array<{ name: string }> };
    expect(list.files.map((f) => f.name)).toEqual(["App-1.zip"]);
  });

  it("ignores other paths and rejects bad names", async () => {
    const bucket = fakeBucket();
    expect(await publicDownload(at("/v1/runs"), bucket)).toBeUndefined();
    expect(await uploadDownload(at("/v1/runs"), bucket)).toBeUndefined();
    expect((await publicDownload(at("/download/..%2Fsecret"), bucket))!.status).toBe(400);
    expect((await publicDownload(at("/download/missing.zip"), bucket))!.status).toBe(404);
    expect((await publicDownload(at("/download/x.zip", { method: "POST" }), bucket))!.status).toBe(405);
    expect((await publicDownload(at("/download"), undefined))!.status).toBe(503);
  });
});

describe("byteRange", () => {
  it("reads single ranges and ignores the rest", () => {
    expect(byteRange(null, 100)).toBeUndefined();
    expect(byteRange("bytes=0-9", 100)).toEqual({ offset: 0, length: 10 });
    expect(byteRange("bytes=90-200", 100)).toEqual({ offset: 90, length: 10 });
    expect(byteRange("bytes=-5", 100)).toEqual({ offset: 95, length: 5 });
    expect(byteRange("bytes=0-1,5-6", 100)).toBeUndefined();
    expect(byteRange("bytes=100-", 100)).toBe("invalid");
  });

  it("shows browsers a download page and gives the app JSON", async () => {
    const bucket = fakeBucket();
    for (const name of ["Architect-Desktop-0.4.0-win32-x64.zip", "Architect-Desktop-0.5.0-win32-x64.zip"]) {
      const start = await uploadDownload(at(`/v1/downloads/${name}/uploads`, { method: "POST" }), bucket);
      const { uploadId } = (await start!.json()) as { uploadId: string };
      const part = await (await uploadDownload(at(`/v1/downloads/${name}/uploads/${uploadId}/1`, { method: "PUT", body: "x" }), bucket))!.json();
      await uploadDownload(at(`/v1/downloads/${name}/uploads/${uploadId}/complete`, { method: "POST", body: JSON.stringify({ parts: [part] }) }), bucket);
      await new Promise((r) => setTimeout(r, 5));
    }
    const api = await publicDownload(at("/download", { headers: { accept: "*/*" } }), bucket);
    expect(api!.headers.get("content-type")).toMatch(/json/);
    const page = await publicDownload(at("/download", { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } }), bucket);
    expect(page!.headers.get("content-type")).toMatch(/text\/html/);
    expect(page!.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await page!.text();
    expect(html).not.toMatch(/<script/i);
    // The newest build is the main button; the older one is listed under earlier versions.
    expect(html.indexOf("Download for Windows (64-bit)")).toBeLessThan(html.indexOf("Earlier versions"));
    expect(html).toMatch(/Version 0\.5\.0[\s\S]*Earlier versions[\s\S]*Architect-Desktop-0\.4\.0-win32-x64\.zip/);
  });

  it("lists the Android app with its version", async () => {
    const f = (name: string) => ({ name, size: 9e6, uploaded: "2026-11-28T00:00:00Z", url: `/download/${name}` });
    const html = await downloadPage([f("Architect-Android-0.6.0.apk"), f("Architect-Desktop-0.6.0-win32-x64.zip")]).text();
    expect(html).toContain("Download for Android");
    expect(html).toContain("Download for Windows (64-bit)");
    expect(html).toMatch(/Version 0\.6\.0 · 9 MB/);
    expect(html).toContain("<title>Download Architect</title>");
    expect(html).not.toContain("Earlier versions");
  });

  it("escapes file names and copes with no builds", async () => {
    const html = await downloadPage([{ name: "a<b>.zip", size: 1, uploaded: "2026-01-01T00:00:00Z", url: "/download/a%3Cb%3E.zip" }]).text();
    expect(html).not.toContain("<b>");
    expect(await downloadPage([]).text()).toContain("No builds are available");
  });

  it("lists the newest builds even when they sort after the first page of keys", async () => {
    const keys = Array.from({ length: 150 }, (_, i) => `A-${String(i).padStart(3, "0")}.zip`);
    const all = [
      ...keys.map((key, i) => ({ key, size: 1, uploaded: new Date(Date.UTC(2026, 0, 1, 0, i)) })),
      { key: "Z-newest.zip", size: 1, uploaded: new Date(Date.UTC(2026, 11, 1)) },
    ];
    const pages: Array<string | undefined> = [];
    const bucket = {
      async list(opts?: { limit?: number; cursor?: string }) {
        pages.push(opts?.cursor);
        const start = opts?.cursor ? Number(opts.cursor) : 0;
        const size = 100; // a store may return fewer keys than asked for
        const objects = all.slice(start, start + size);
        const next = start + size;
        return next < all.length ? { objects, truncated: true, cursor: String(next) } : { objects, truncated: false };
      },
    } as unknown as DownloadBucket;
    const res = await publicDownload(new Request("https://x.test/download"), bucket);
    const list = (await res!.json()) as { files: Array<{ name: string }> };
    expect(pages).toEqual([undefined, "100"]);
    expect(list.files[0]!.name).toBe("Z-newest.zip");
    expect(list.files).toHaveLength(100);
  });
});
