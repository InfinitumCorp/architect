/**
 * Connections — the "app / MCP connections" OpenBot capability, as a registry a person keeps: the
 * tools and services their bots may use (an MCP server, a third-party app, a site). Each connection is
 * a name, a kind, a target the person supplies, and an optional note. When a run is staffed with an
 * agent or bot, the owner's connections are surfaced to it as context ("tools available to you"), so it
 * knows what it may reach for. Actual access still goes through Architect's existing ecosystem / MCP
 * instrument and the gate — this registry adds no new execution path.
 *
 * No credentials are stored here: a connection records only a name, kind, target and note (all supplied
 * by the person). Secrets stay in the environment, exactly as the brief requires. The model is grounded
 * in OpenBot's public connections contract (api/openapi/connections.yaml, MIT — see
 * THIRD_PARTY_NOTICES.md) and re-implemented in Architect's own style. Storage is a per-data-directory
 * JSON silo, keyed to the Cumulus://ID owner.
 */
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

export type ConnectionKind = "mcp" | "app" | "site" | "other";

export interface Connection {
  id: string;
  owner: string;
  name: string;
  kind: ConnectionKind;
  /** What the connection points at: an MCP URL, an app name, a site — supplied by the person. */
  target: string;
  note?: string;
  createdAt: string;
}

const MAX_CONNECTIONS = 2_000;
const KINDS: ConnectionKind[] = ["mcp", "app", "site", "other"];
/** Keys that must never be stored — this registry holds no secrets. */
// Whole words only: "Keynote", "Author portal" or "bypass the proxy" are not secrets.
const SECRET_KEYS = /\b(?:pass(?:word|phrase|code)?s?|secrets?|tokens?|(?:api[-_ ]?)?keys?|credentials?|auth)\b|api[-_]?key|access[-_]?token/i;

/** A URL with a login in it, or a key/token query parameter. The target is stored and shown to the model. */
function carriesCredential(target: string): boolean {
  let url: URL;
  try {
    // "host/sse?api_key=…" has no scheme but is still a URL with a key in it.
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}`);
  } catch {
    return false; // an app or site name
  }
  if (url.username || url.password) return true;
  // Tokens ride in the fragment too (#access_token=… in OAuth implicit-flow links).
  const keys = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
  return keys.some((k) => /pass|secret|token|key$|credential|^auth|^sig(nature)?$/i.test(k));
}

export class ConnectionStore {
  private file: string;
  private loading?: Promise<void>;
  private connections: Connection[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "connections", "connections.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<Connection>(this.rest, this.file, "connections", "connections", "connections").then(
      (list) => {
        this.connections = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.connections = capPerOwner(this.connections, MAX_CONNECTIONS);
    await writeSealedText(this.rest, this.file, "connections", "connections", JSON.stringify({ version: 1, connections: this.connections }, null, 2));
  }

  async create(input: { owner?: string; name: string; kind?: ConnectionKind; target: string; note?: string }): Promise<Connection> {
    await this.load();
    const name = String(input.name ?? "").trim().slice(0, 120);
    const target = String(input.target ?? "").trim().slice(0, 500);
    if (!name) throw new Error("a connection needs a name");
    if (!target) throw new Error("a connection needs a target (an MCP URL, app name or site)");
    // Refuse anything that looks like a secret — this registry never stores credentials.
    if (SECRET_KEYS.test(name) || SECRET_KEYS.test(input.note ?? "")) {
      throw new Error("connections hold no secrets — keep keys and tokens in the environment");
    }
    if (carriesCredential(target)) {
      throw new Error("connections hold no secrets — remove the password, key or token from the target");
    }
    const conn: Connection = {
      id: `con_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      name,
      kind: KINDS.includes(input.kind as ConnectionKind) ? (input.kind as ConnectionKind) : "app",
      target,
      note: input.note ? String(input.note).trim().slice(0, 500) : undefined,
      createdAt: new Date().toISOString(),
    };
    this.connections.push(conn);
    await this.persist();
    return conn;
  }

  async remove(owner: string, id: string): Promise<{ removed: boolean }> {
    await this.load();
    const before = this.connections.length;
    this.connections = this.connections.filter((c) => !(c.id === id && c.owner === owner));
    const removed = this.connections.length < before;
    if (removed) await this.persist();
    return { removed };
  }

  async list(owner: string): Promise<Connection[]> {
    await this.load();
    return this.connections.filter((c) => c.owner === owner).reverse();
  }

  async listAll(): Promise<Connection[]> {
    await this.load();
    return this.connections.slice().reverse();
  }

  /** A short one-line-per-connection summary to surface to an agent as context (no targets dumped raw). */
  async summaryFor(owner: string): Promise<string[]> {
    await this.load();
    return this.connections
      .filter((c) => c.owner === owner)
      .map((c) => `${c.name} (${c.kind}: ${c.target})${c.note ? ` — ${c.note}` : ""}`);
  }
}

/** Fold the owner's connections into a run as a short "tools available to you" preamble. */
export function withConnections(goal: string, connections: string[]): string {
  if (!connections.length) return goal;
  const lines = connections.map((c) => `- ${c}`).join("\n");
  return `${goal}\n\nTools and connections available to you (use them only through the usual gate, and only when the task calls for it):\n${lines}`;
}
