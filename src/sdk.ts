/**
 * @infinitum/architect SDK — how every Infinitum product folds Architect in.
 *
 *   const architect = new ArchitectClient({ baseUrl: process.env.ARCHITECT_URL, token: process.env.ARCHITECT_TOKEN });
 *
 *   // Spectre: turn a renewal risk into finished work
 *   await architect.signal("spectre", "renewal_risk", { account: "Acme", owner: "dana@acme.example", reason: "usage down 40%" });
 *
 *   // Any product: describe an outcome directly
 *   const run = await architect.run({ goal: "Compare these suppliers and bring me the final price", autonomy: "accompaniment" });
 *   for await (const ev of architect.events(run.id)) console.log(ev.type);
 *
 * Dependency-free (uses global fetch), so it runs in Node 18+, browsers, VEIL</> and edge runtimes.
 */
import type { ApprovalRequest, Autonomy, Permission, Run, RunEvent } from "./types.js";

export type { ApprovalRequest, Autonomy, Permission, Run, RunEvent } from "./types.js";

export interface ArchitectClientOptions {
  baseUrl?: string;
  token?: string;
  fetch?: typeof fetch;
}

export interface StartRunRequest {
  goal: string;
  autonomy?: Autonomy;
  inputs?: Record<string, string>;
  startUrl?: string;
  permissions?: Permission[];
  /** Compose the Score only; perform later with `perform(runId)`. */
  composeOnly?: boolean;
  /** Spending limit in USD; the run hands off when it is reached. */
  budgetUsd?: number;
  /** Continue an earlier run: this goal is a follow-up message in the same session. */
  followUp?: string;
  /** A model id or tier from GET /v1/models; default "auto". */
  model?: string;
}

export class ArchitectError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const TERMINAL = new Set(["succeeded", "failed", "rehearsed", "handed_off"]);
const REPLAY_QUIET_MS = 2_000;

export class ArchitectClient {
  private baseUrl: string;
  private token?: string;
  private f: typeof fetch;

  constructor(opts: ArchitectClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? "http://localhost:7337").replace(/\/$/, "");
    this.token = opts.token;
    this.f = opts.fetch ?? fetch;
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.f(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // A proxy's HTML error page, or a gateway timeout: still an HTTP failure with its status.
      throw new ArchitectError(res.status, res.ok ? `the server sent a reply that is not JSON (HTTP ${res.status})` : `HTTP ${res.status} ${res.statusText || text.slice(0, 200)}`.trim());
    }
    if (!res.ok) throw new ArchitectError(res.status, (data as { error?: string })?.error ?? res.statusText);
    return data as T;
  }

  run(request: StartRunRequest): Promise<Run> {
    return this.req("POST", "/v1/runs", request);
  }
  getRun(runId: string): Promise<Run> {
    return this.req("GET", `/v1/runs/${encodeURIComponent(runId)}`);
  }
  listRuns(limit = 50): Promise<Run[]> {
    return this.req("GET", `/v1/runs?limit=${limit}`);
  }
  perform(runId: string) {
    return this.req<{ ok: true }>("POST", `/v1/runs/${encodeURIComponent(runId)}/perform`, {});
  }
  recover(runId: string, budgetUsd?: number) {
    return this.req<{ ok: true }>("POST", `/v1/runs/${encodeURIComponent(runId)}/recover`, { budgetUsd });
  }
  encore(runId: string, inputs: Record<string, string>, autonomy?: Autonomy) {
    return this.req<{ ok: true; runId: string }>("POST", `/v1/runs/${encodeURIComponent(runId)}/encore`, { inputs, autonomy });
  }
  cancel(runId: string) {
    return this.req<{ ok: true }>("POST", `/v1/runs/${encodeURIComponent(runId)}/cancel`, {});
  }
  approvals(): Promise<ApprovalRequest[]> {
    return this.req("GET", "/v1/approvals");
  }
  decide(approvalId: string, approved: boolean, note?: string, by?: string) {
    return this.req<{ ok: true }>("POST", `/v1/approvals/${encodeURIComponent(approvalId)}`, { approved, note, by });
  }
  /** Send a product signal; a matching trigger rule starts a Score. */
  signal(product: string, type: string, payload: Record<string, unknown>) {
    return this.req<{ accepted: boolean; started: boolean; runId?: string; reason?: string }>(
      "POST",
      `/v1/signals/${encodeURIComponent(product)}`,
      { type, payload },
    );
  }

  /** DeepSearch: several planned web searches, merged sources, one answer citing them by number. */
  deepSearch(query: string, context?: string) {
    return this.req<{
      query: string;
      plan: string[];
      answer: string | null;
      cited: number[];
      sources: Array<{ n: number; title: string; url: string; snippet: string }>;
      steps: Array<{ query: string; found: number; error?: string }>;
    }>("POST", "/v1/search/deep", { query, context });
  }
  /** Go to symbol: functions, classes and types in the server's project folder, fuzzy-matched. */
  codeSymbols(query = "", max = 50) {
    return this.req<{ symbols: Array<{ name: string; kind: string; path: string; line: number }> }>(
      "GET",
      `/v1/code/symbols?q=${encodeURIComponent(query)}&max=${max}`,
    );
  }
  /** AI review of the project's uncommitted changes (local server only). */
  codeReview(path?: string) {
    return this.req<{ findings: Array<{ path: string; line: number; severity: "important" | "nit"; summary: string }>; reviewed: boolean; git: boolean }>(
      "POST",
      "/v1/code/review",
      { path },
    );
  }
  /** Checkpoints saved before accepted AI changes, newest first. */
  codeCheckpoints() {
    return this.req<{ checkpoints: Array<{ id: string; at: string; label: string; paths: string[] }> }>("GET", "/v1/code/checkpoints");
  }

  /** Poll until the run reaches a terminal state. */
  async waitForRun(runId: string, { intervalMs = 2_000, timeoutMs = 60 * 60 * 1000 } = {}): Promise<Run> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const run = await this.getRun(runId);
      if (TERMINAL.has(run.status)) return run;
      if (Date.now() > deadline) throw new ArchitectError(408, `run ${runId} still ${run.status}`);
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  /** Stream a run's events (replay, then live) until the run finishes. */
  async *events(runId: string): AsyncGenerator<RunEvent> {
    const qs = this.token ? `?token=${encodeURIComponent(this.token)}` : "";
    const res = await this.f(`${this.baseUrl}/v1/runs/${encodeURIComponent(runId)}/events${qs}`);
    if (!res.ok || !res.body) throw new ArchitectError(res.status, "could not open event stream");
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    // A recovered run's stored log holds the earlier attempt's final status, so one seen during the
    // replay only counts once the replay ends without the run having resumed.
    let replayed = false;
    let finished = false;
    // However the stream ends (finished, a bad line, or the caller breaking out), close the connection.
    try {
      for (;;) {
        const reading = reader.read();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Older servers do not mark the end of the replay: a quiet stream after a final status ends it.
        const next =
          finished && !replayed
            ? await Promise.race([reading, new Promise<null>((r) => (timer = setTimeout(() => r(null), REPLAY_QUIET_MS)))])
            : await reading;
        clearTimeout(timer);
        if (!next) break;
        if (next.done) return;
        buffer += next.value;
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (chunk === ": replayed") replayed = true;
          const data = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (data) {
            const ev = JSON.parse(data.slice(6)) as RunEvent;
            yield ev;
            if (ev.type === "run.status") finished = TERMINAL.has(String(ev.data.status));
            else if (ev.type === "run.recovering") finished = false;
          }
          if (finished && replayed) return;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}
