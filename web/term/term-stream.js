// Server-sent events for the terminal's streamed replies. parseSse is pure (no DOM, no fetch) so it can be tested;
// readSse reads a fetch Response body and hands each parsed event to a callback.

/**
 * Split complete events off the front of `buffer`. Returns the events found and the unfinished rest,
 * which the caller keeps and appends the next chunk to. Lines starting with ":" are comments and are skipped.
 */
export function parseSse(buffer) {
  const events = [];
  const text = String(buffer ?? "").replace(/\r\n?/g, "\n");
  let rest = text;
  let end;
  while ((end = rest.indexOf("\n\n")) !== -1) {
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let event = "message";
    const data = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value || "message";
      else if (field === "data") data.push(value);
    }
    if (data.length) events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

/** The JSON payload of an event, or null when it is not JSON. */
export function eventJson(ev) {
  try {
    const v = JSON.parse(ev.data);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Read a fetch Response as an event stream. onEvent({ event, data }) runs for each event as it arrives;
 * if it throws, reading stops and the error propagates.
 */
export async function readSse(response, onEvent) {
  if (!response.body) throw new Error("The server sent no reply.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parsed = parseSse(buf);
    buf = parsed.rest;
    for (const ev of parsed.events) onEvent(ev);
  }
  buf += decoder.decode();
  for (const ev of parseSse(`${buf}\n\n`).events) onEvent(ev);
}
