#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createMilServer } from "./server.js";
import { isPhase } from "./gate.js";
import { ArchitectMil } from "./service.js";
import { HttpOdinClient } from "./odin.js";
import { parseRoster, type Roster } from "./roster.js";
import { MilError } from "./validate.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: NodeJS.ProcessEnv;
}

const HELP = `architect-mil — ODIN Decide layer

Turns an approved plan into tasks for people, aircraft and systems.
Every step requires a commander on the roster. There is no bypass.

  architect-mil roster check --roster <file>
  architect-mil plan accept --data <dir> --roster <file> --file <plan.json>
  architect-mil plan decompose --data <dir> --roster <file> --plan <id> \\
      --commander <id> --authority <ref> --statement <text>
  architect-mil task list --data <dir> [--phase <phase>] [--asset <class>]
  architect-mil task show --data <dir> --task <id>
  architect-mil task decide --data <dir> --roster <file> --task <id> --to <phase> \\
      --commander <id> --authority <ref> --statement <text>
  architect-mil orders --data <dir>
  architect-mil audit verify --data <dir>
  architect-mil odin pull --data <dir> --roster <file>
  architect-mil odin push --data <dir> --task <id>
  architect-mil odin sync --data <dir> --task <id>
  architect-mil serve --data <dir> --roster <file> [--host 127.0.0.1] [--port 7347]

Environment:
  ARCHITECT_MIL_DATA     ledger directory, if --data is omitted
  ARCHITECT_MIL_ROSTER   roster file, if --roster is omitted
  ARCHITECT_MIL_TOKEN    required to serve; at least 16 characters; not stored
  ODIN_BASE_URL          https origin, or http on localhost
  ODIN_TOKEN             required for odin pull, push and sync; not stored
`;

interface Flags {
  _: string[];
  get(name: string): string | undefined;
}

function parseArgs(argv: string[]): Flags {
  const rest: string[] = [];
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) map.set(body.slice(0, eq), body.slice(eq + 1));
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) map.set(body, argv[++i]!);
      else map.set(body, "");
    } else rest.push(arg);
  }
  return { _: rest, get: (name) => map.get(name) };
}

async function readJsonFile(file: string): Promise<unknown> {
  const info = await stat(file);
  if (info.size > 1_000_000) throw new MilError(`${file} is too large`);
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    throw new MilError(`${file} is not JSON`);
  }
}

async function loadRoster(flags: Flags, env: NodeJS.ProcessEnv): Promise<Roster> {
  const file = flags.get("roster") ?? env.ARCHITECT_MIL_ROSTER;
  if (!file) throw new MilError("pass --roster or set ARCHITECT_MIL_ROSTER");
  return parseRoster(await readJsonFile(file));
}

function dataDir(flags: Flags, env: NodeJS.ProcessEnv): string {
  const dir = flags.get("data") ?? env.ARCHITECT_MIL_DATA;
  if (!dir) throw new MilError("pass --data or set ARCHITECT_MIL_DATA");
  return dir;
}

function required(flags: Flags, name: string): string {
  const value = flags.get(name);
  if (!value) throw new MilError(`pass --${name}`);
  return value;
}

function print(io: CliIo, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

export async function main(argv: string[], io: CliIo = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t), env: process.env }): Promise<number> {
  const flags = parseArgs(argv);
  const [command, sub] = flags._;
  try {
    if (command === undefined || command === "help" || flags.get("help") !== undefined) {
      io.stdout(HELP);
      return 0;
    }
    if (command === "roster" && sub === "check") {
      const roster = await loadRoster(flags, io.env);
      print(io, { commanders: roster.commanders.map((commander) => ({ id: commander.id, roles: commander.roles })) });
      if (roster.commanders.length === 0) {
        io.stderr("architect-mil: the roster is empty, so every decision will be refused\n");
        return 1;
      }
      return 0;
    }
    if (command === "audit" && sub === "verify") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, await mil.verify());
      return 0;
    }
    if (command === "plan" && sub === "accept") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), await loadRoster(flags, io.env));
      print(io, await mil.acceptPlan(await readJsonFile(required(flags, "file"))));
      return 0;
    }
    if (command === "plan" && sub === "decompose") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), await loadRoster(flags, io.env));
      print(io, {
        tasks: await mil.decompose(required(flags, "plan"), {
          commanderId: required(flags, "commander"),
          authority: required(flags, "authority"),
          statement: required(flags, "statement"),
          at: flags.get("at"),
          id: flags.get("id"),
        }),
      });
      return 0;
    }
    if (command === "task" && sub === "list") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, { tasks: await mil.listTasks({ phase: flags.get("phase"), assetClass: flags.get("asset") }) });
      return 0;
    }
    if (command === "task" && sub === "show") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, await mil.getTask(required(flags, "task")));
      return 0;
    }
    if (command === "task" && sub === "decide") {
      const to = required(flags, "to");
      if (!isPhase(to)) throw new MilError("to must name a task phase");
      const mil = await ArchitectMil.open(dataDir(flags, io.env), await loadRoster(flags, io.env));
      print(io, await mil.decide(required(flags, "task"), {
        to,
        commanderId: required(flags, "commander"),
        authority: required(flags, "authority"),
        statement: required(flags, "statement"),
        at: flags.get("at"),
        id: flags.get("id"),
      }));
      return 0;
    }
    if (command === "orders") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, { orders: await mil.orders() });
      return 0;
    }
    if (command === "odin" && sub === "pull") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), await loadRoster(flags, io.env));
      const client = HttpOdinClient.fromEnv(io.env);
      const plans = await client.pullPlans();
      const accepted = [];
      const rejected = [];
      for (const plan of plans) {
        try {
          accepted.push(await mil.acceptPlan(plan));
        } catch (error) {
          rejected.push({ error: error instanceof Error ? error.message : "rejected" });
        }
      }
      print(io, { accepted: accepted.map((plan) => plan.id), rejected });
      return rejected.length === 0 ? 0 : 1;
    }
    if (command === "odin" && sub === "push") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, await mil.pushOrder(required(flags, "task"), HttpOdinClient.fromEnv(io.env)));
      return 0;
    }
    if (command === "odin" && sub === "sync") {
      const mil = await ArchitectMil.open(dataDir(flags, io.env), { commanders: [] });
      print(io, await mil.syncStatus(required(flags, "task"), HttpOdinClient.fromEnv(io.env)));
      return 0;
    }
    if (command === "serve") {
      const token = io.env.ARCHITECT_MIL_TOKEN ?? "";
      const host = flags.get("host") ?? "127.0.0.1";
      const port = Number(flags.get("port") ?? "7347");
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MilError("port must be 1-65535");
      const mil = await ArchitectMil.open(dataDir(flags, io.env), await loadRoster(flags, io.env));
      let odin: HttpOdinClient | undefined;
      if (io.env.ODIN_BASE_URL) odin = HttpOdinClient.fromEnv(io.env);
      const server = createMilServer({ mil, token, odin });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve());
      });
      io.stderr(`architect-mil: listening on http://${host}:${port}\n`);
      await new Promise<void>((resolve) => {
        const stop = () => server.close(() => resolve());
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return 0;
    }
    io.stderr(`architect-mil: unknown command ${command}${sub ? ` ${sub}` : ""}\n${HELP}`);
    return 2;
  } catch (error) {
    io.stderr(`architect-mil: ${error instanceof Error ? error.message : "failed"}\n`);
    return error instanceof MilError && error.code === "not_found" ? 1 : 1;
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`architect-mil: ${error instanceof Error ? error.message : "failed"}\n`);
      process.exit(1);
    },
  );
}
