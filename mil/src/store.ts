import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyChain } from "./audit.js";
import { emptyState, readAuditRecord, verifyLedger, type LedgerState } from "./ledger.js";
import { readStoredPlan, readStoredTask } from "./schema.js";
import { CommittedRefusal, MilError, requireObject } from "./validate.js";

async function atomicWrite(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, text, { encoding: "utf8", flag: "w" });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

function parseLedger(text: string): LedgerState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new MilError("ledger is not JSON");
  }
  const obj = requireObject(value, "ledger");
  if (obj.version !== 1) throw new MilError("ledger version is not 1");
  if (!Array.isArray(obj.plans) || !Array.isArray(obj.tasks) || !Array.isArray(obj.audit)) {
    throw new MilError("ledger shape is wrong");
  }
  const extra = Object.keys(obj).filter((key) => !["version", "plans", "tasks", "audit"].includes(key));
  if (extra.length) throw new MilError(`ledger has unexpected fields: ${extra.sort().join(", ")}`);
  const state: LedgerState = {
    version: 1,
    plans: obj.plans.map((item) => readStoredPlan(item)),
    tasks: obj.tasks.map((item) => readStoredTask(item)),
    audit: obj.audit.map((item, index) => readAuditRecord(item, index)),
  };
  const chain = verifyChain(state.audit);
  if (!chain.ok) throw new MilError(`audit ${chain.reason} at ${chain.index}`);
  const ledger = verifyLedger(state);
  if (!ledger.ok) throw new MilError(ledger.reason);
  return state;
}

/**
 * One JSON document holds plans, tasks and the audit chain, written by rename
 * so a crash cannot leave a half-written ledger. One process owns the directory.
 */
export class Ledger {
  private tail: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string | null,
    private state: LedgerState,
  ) {}

  static memory(): Ledger {
    return new Ledger(null, emptyState());
  }

  static async open(dir: string): Promise<Ledger> {
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "ledger.json");
    try {
      return new Ledger(file, parseLedger(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Ledger(file, emptyState());
      throw error;
    }
  }

  /** A consistent copy. The function must not mutate the state it is given. */
  read<T>(fn: (state: LedgerState) => T): Promise<T> {
    const run = this.tail.then(() => fn(structuredClone(this.state)));
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Mutate a copy. The copy is kept only when it still verifies.
   * A CommittedRefusal is kept too: the refusal is part of the audit.
   */
  exclusive<T>(fn: (state: LedgerState) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const draft = structuredClone(this.state);
      try {
        const result = await fn(draft);
        await this.persist(draft);
        return structuredClone(result);
      } catch (error) {
        if (error instanceof CommittedRefusal) await this.persist(draft);
        throw error;
      }
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persist(draft: LedgerState): Promise<void> {
    const chain = verifyChain(draft.audit);
    if (!chain.ok) throw new MilError(`audit chain broke at ${chain.index}: ${chain.reason}`);
    const ledger = verifyLedger(draft);
    if (!ledger.ok) throw new MilError(ledger.reason);
    if (this.file) await atomicWrite(this.file, `${JSON.stringify(draft, null, 2)}\n`);
    this.state = draft;
  }
}
