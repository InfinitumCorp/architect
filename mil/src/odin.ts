import type { AssetClass, Task, TaskEffect, TaskPhase } from "./types.js";
import { exactKeys, MilError, requireId, requireObject } from "./validate.js";

export interface OdinTaskOrder {
  version: 1;
  product: "architect-mil";
  taskId: string;
  planId: string;
  assetClass: AssetClass;
  assignee: string;
  effect: TaskEffect;
  summary: string;
  instruction: string;
  constraints: string[];
  releasedBy: string;
  releasedAt: string;
  authority: string;
}

export interface OdinStatus {
  version: 1;
  product: "architect-mil";
  taskId: string;
  phase: TaskPhase;
  commanderId: string;
  at: string;
  authority: string;
  statement: string;
}

export interface OdinClient {
  /** Approved plans waiting in ODIN, unwrapped from their envelopes. */
  pullPlans(): Promise<unknown[]>;
  /** Deliver one already-released order. ODIN must treat taskId as idempotent. */
  pushOrder(order: OdinTaskOrder): Promise<{ odinRef: string }>;
  /** Tell ODIN the commander-accepted phase. This does not create a new order. */
  pushStatus(status: OdinStatus): Promise<void>;
}

const ISSUABLE = new Set<TaskPhase>(["released", "acknowledged", "reported", "closed"]);

export function isIssuable(phase: TaskPhase): boolean {
  return ISSUABLE.has(phase);
}

/** An order ODIN may see. Drafts, pending work, denials and revocations are not orders. */
export function toOdinOrder(task: Task): OdinTaskOrder {
  const release = task.decisions.find((decision) => decision.to === "released");
  if (!release || !isIssuable(task.phase)) {
    throw new MilError("only a commander-released task can be issued");
  }
  return {
    version: 1,
    product: "architect-mil",
    taskId: task.id,
    planId: task.planId,
    assetClass: task.assetClass,
    assignee: task.assignee,
    effect: task.effect,
    summary: task.summary,
    instruction: task.instruction,
    constraints: [...task.constraints],
    releasedBy: release.commanderId,
    releasedAt: release.at,
    authority: release.authority,
  };
}

/** A phase ODIN may be told. ODIN never hears about a task before it is released. */
export function toOdinStatus(task: Task): OdinStatus {
  const issued = task.decisions.some((decision) => decision.to === "released");
  const last = task.decisions[task.decisions.length - 1];
  const reportable = issued && last && (isIssuable(task.phase) || task.phase === "revoked");
  if (!reportable || !last) {
    throw new MilError("ODIN is told a phase only after a commander has released the task");
  }
  return {
    version: 1,
    product: "architect-mil",
    taskId: task.id,
    phase: task.phase,
    commanderId: last.commanderId,
    at: last.at,
    authority: last.authority,
    statement: last.statement,
  };
}

/** ODIN wraps a plan it believes is already approved. MIL checks that approval itself. */
export function readOdinEnvelope(input: unknown): unknown {
  const obj = requireObject(input, "envelope");
  exactKeys(obj, ["odin", "version", "plan"], "envelope");
  if (obj.odin !== "decide") throw new MilError("envelope odin must be decide");
  if (obj.version !== 1) throw new MilError("envelope version must be 1");
  return obj.plan;
}

/** The base is an origin. Local http is only for tests. Credentials never sit in the URL. */
export function assertOdinBaseUrl(base: string): URL {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new MilError("ODIN_BASE_URL is not a URL", "unavailable");
  }
  if (url.username || url.password) throw new MilError("ODIN_BASE_URL must not contain credentials", "unavailable");
  if (url.search || url.hash) throw new MilError("ODIN_BASE_URL must not contain a query or fragment", "unavailable");
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new MilError("ODIN_BASE_URL must be an origin, without a path", "unavailable");
  }
  if (url.protocol === "https:") return url;
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (loopback) return url;
  throw new MilError("ODIN_BASE_URL must be https, or http on localhost", "unavailable");
}

export class HttpOdinClient implements OdinClient {
  private readonly origin: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: { baseUrl: string; token: string; fetchImpl?: typeof fetch },
  ) {
    const url = assertOdinBaseUrl(options.baseUrl);
    if (options.token.length < 16) throw new MilError("ODIN_TOKEN must be at least 16 characters", "unavailable");
    this.origin = url.origin;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static fromEnv(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): HttpOdinClient {
    const baseUrl = env.ODIN_BASE_URL ?? "";
    const token = env.ODIN_TOKEN ?? "";
    if (!baseUrl) throw new MilError("ODIN_BASE_URL is not set", "unavailable");
    if (!token) throw new MilError("ODIN_TOKEN is not set", "unavailable");
    return new HttpOdinClient({ baseUrl, token, fetchImpl });
  }

  pullPlans(): Promise<unknown[]> {
    return this.plans();
  }

  async pushOrder(order: OdinTaskOrder): Promise<{ odinRef: string }> {
    const body = await this.call("POST", "/architect-mil/v1/orders", order);
    const obj = requireObject(body, "ODIN order");
    return { odinRef: requireId(obj.odinRef, "odinRef") };
  }

  async pushStatus(status: OdinStatus): Promise<void> {
    await this.call("POST", "/architect-mil/v1/status", status);
  }

  private async plans(): Promise<unknown[]> {
    const body = await this.call("GET", "/architect-mil/v1/plans");
    const obj = requireObject(body, "ODIN plans");
    exactKeys(obj, ["plans"], "ODIN plans");
    if (!Array.isArray(obj.plans)) throw new MilError("ODIN plans must be a list", "unavailable");
    return obj.plans.map((item) => readOdinEnvelope(item));
  }

  private async call(method: string, pathname: string, body?: unknown): Promise<unknown> {
    const url = new URL(pathname, this.origin);
    if (url.origin !== this.origin) throw new MilError("ODIN path escaped the base URL", "unavailable");
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        redirect: "manual",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new MilError("ODIN did not answer", "unavailable");
    }
    if (response.status >= 300 && response.status < 400) throw new MilError("ODIN redirect refused", "unavailable");
    const text = await response.text();
    if (text.length > 1_000_000) throw new MilError("ODIN response is too large", "unavailable");
    if (response.status < 200 || response.status >= 300) {
      throw new MilError(`ODIN returned ${response.status}`, "unavailable");
    }
    if (!text) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new MilError("ODIN response is not JSON", "unavailable");
    }
  }
}
