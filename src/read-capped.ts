/**
 * Reads at most `max` bytes of a response body and stops the transfer there, so a huge or endless
 * response cannot fill memory. `truncated` says there was more. Works in the Cloudflare Worker.
 */
export async function readCapped(res: Response, max: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) {
    const all = new Uint8Array(await res.arrayBuffer());
    return { bytes: all.subarray(0, max), truncated: all.length > max };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  while (!truncated) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    truncated = value.byteLength > max - size;
    const chunk = truncated ? value.subarray(0, max - size) : value;
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  if (truncated) await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}
