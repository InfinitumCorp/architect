import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readOdinEnvelope, type OdinClient } from "./odin.js";
import { ArchitectMil } from "./service.js";
import { MilError } from "./validate.js";

export interface MilServerOptions {
  mil: ArchitectMil;
  /** Shared secret for this process. Never a default, never written to the ledger. */
  token: string;
  odin?: OdinClient;
}

function bearerOk(header: string | undefined, expected: string): boolean {
  const presented = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const got = Buffer.from(presented);
  const want = Buffer.from(expected);
  if (got.length !== want.length) {
    timingSafeEqual(want, want);
    return false;
  }
  return timingSafeEqual(got, want);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function statusFor(error: MilError): number {
  if (error.code === "not_found") return 404;
  if (error.code === "conflict") return 409;
  if (error.code === "unavailable") return 503;
  return 400;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers["content-type"];
  if (typeof type !== "string" || !type.startsWith("application/json")) {
    throw new MilError("content-type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 1_000_000) throw new MilError("body is too large");
    chunks.push(buf);
  }
  if (size === 0) throw new MilError("body is required");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new MilError("body is not JSON");
  }
}

function requireOdin(odin: OdinClient | undefined): OdinClient {
  if (!odin) throw new MilError("ODIN is not configured", "unavailable");
  return odin;
}

/**
 * Loopback HTTP API. Every mutating route goes through ArchitectMil, so a
 * caller cannot set a task phase except by a commander decision.
 */
export function createMilServer(options: MilServerOptions): Server {
  if (options.token.length < 16) throw new MilError("ARCHITECT_MIL_TOKEN must be at least 16 characters");
  const { mil } = options;

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = req.method ?? "GET";
    try {
      if (method === "GET" && path === "/v1/health") {
        send(res, 200, { ok: true, edition: "architect-mil" });
        return;
      }
      if (!bearerOk(req.headers.authorization, options.token)) {
        send(res, 401, { error: "unauthorized", code: "rejected" });
        return;
      }
      if (method === "GET" && path === "/v1/audit") {
        send(res, 200, await mil.verify());
        return;
      }
      if (method === "POST" && path === "/v1/plans") {
        send(res, 200, await mil.acceptPlan(await readJson(req)));
        return;
      }
      if (method === "GET" && path === "/v1/plans") {
        send(res, 200, { plans: await mil.listPlans() });
        return;
      }
      if (method === "GET" && path === "/v1/tasks") {
        send(res, 200, {
          tasks: await mil.listTasks({
            phase: url.searchParams.get("phase") ?? undefined,
            assetClass: url.searchParams.get("asset") ?? undefined,
          }),
        });
        return;
      }
      if (method === "GET" && path === "/v1/orders") {
        send(res, 200, { orders: await mil.orders() });
        return;
      }
      if (method === "POST" && path === "/v1/odin/plans") {
        send(res, 200, await mil.acceptPlan(readOdinEnvelope(await readJson(req))));
        return;
      }
      if (method === "GET" && path === "/v1/odin/orders") {
        send(res, 200, { orders: await mil.orders() });
        return;
      }
      if (method === "POST" && path === "/v1/odin/reports") {
        const body = await readJson(req);
        if (body === null || typeof body !== "object" || Array.isArray(body)) throw new MilError("body must be an object");
        const record = body as Record<string, unknown>;
        if (typeof record.taskId !== "string") throw new MilError("taskId is required");
        send(res, 200, await mil.noteReport(record.taskId, record.status));
        return;
      }
      if (method === "POST" && path === "/v1/odin/push") {
        const body = await readJson(req);
        if (body === null || typeof body !== "object" || Array.isArray(body)) throw new MilError("body must be an object");
        const taskId = (body as Record<string, unknown>).taskId;
        if (typeof taskId !== "string") throw new MilError("taskId is required");
        send(res, 200, await mil.pushOrder(taskId, requireOdin(options.odin)));
        return;
      }
      if (method === "POST" && path === "/v1/odin/sync") {
        const body = await readJson(req);
        if (body === null || typeof body !== "object" || Array.isArray(body)) throw new MilError("body must be an object");
        const taskId = (body as Record<string, unknown>).taskId;
        if (typeof taskId !== "string") throw new MilError("taskId is required");
        send(res, 200, await mil.syncStatus(taskId, requireOdin(options.odin)));
        return;
      }

      const decompose = /^\/v1\/plans\/([^/]+)\/decompose$/.exec(path);
      if (method === "POST" && decompose) {
        send(res, 200, { tasks: await mil.decompose(decodeURIComponent(decompose[1]!), await readJson(req)) });
        return;
      }
      const plan = /^\/v1\/plans\/([^/]+)$/.exec(path);
      if (method === "GET" && plan) {
        send(res, 200, await mil.getPlan(decodeURIComponent(plan[1]!)));
        return;
      }
      const decide = /^\/v1\/tasks\/([^/]+)\/decide$/.exec(path);
      if (method === "POST" && decide) {
        send(res, 200, await mil.decide(decodeURIComponent(decide[1]!), await readJson(req)));
        return;
      }
      const task = /^\/v1\/tasks\/([^/]+)$/.exec(path);
      if (method === "GET" && task) {
        send(res, 200, await mil.getTask(decodeURIComponent(task[1]!)));
        return;
      }
      send(res, 404, { error: "not found", code: "not_found" });
    } catch (error) {
      if (error instanceof URIError) {
        send(res, 400, { error: "bad path", code: "rejected" });
        return;
      }
      if (error instanceof MilError) {
        send(res, statusFor(error), { error: error.message, code: error.code });
        return;
      }
      send(res, 500, { error: "internal error", code: "rejected" });
    }
  });
}
