/**
 * Checkpoints for the coding IDE, like Cursor's "restore checkpoint": before Architect writes
 * accepted AI changes, it saves the files as they were, so a person can roll the project back.
 * Kept as JSON under <project>/.architect/checkpoints (a folder the tree, search and git skip).
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { readSealedText, writeSealedText, type AtRest } from "./crypto/atrest.js";
import type { CodebaseService } from "./code.js";

export interface Checkpoint {
  id: string;
  at: string;
  label: string;
  files: Array<{ path: string; existed: boolean; content: string }>;
}

const KEEP = 50;
const ID = /^cp_[0-9a-f]{12}$/;

export class CheckpointStore {
  private dir: string;
  constructor(private code: CodebaseService, private rest?: AtRest) {
    this.dir = path.join(code.root, ".architect", "checkpoints");
  }

  /** Save the current contents of these files (missing files are remembered as missing). */
  async save(paths: string[], label = "Before AI changes"): Promise<Checkpoint> {
    const files: Checkpoint["files"] = [];
    for (const p of [...new Set(paths)].slice(0, 200)) {
      const full = await this.code.resolve(p);
      // Only a missing file counts as missing: restoring would delete one that merely failed to read.
      const content = await readFile(full, "utf8").catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      files.push({ path: this.code.rel(full), existed: content !== null, content: content ?? "" });
    }
    const cp: Checkpoint = { id: `cp_${randomBytes(6).toString("hex")}`, at: new Date().toISOString(), label: label.slice(0, 120), files };
    await mkdir(this.dir, { recursive: true });
    await writeSealedText(this.rest, path.join(this.dir, `${cp.id}.json`), "checkpoints", cp.id, JSON.stringify(cp));
    await this.prune();
    return cp;
  }

  /** Newest first, without file contents. */
  async list(): Promise<Array<{ id: string; at: string; label: string; paths: string[] }>> {
    const all = await this.all();
    return all.map((c) => ({ id: c.id, at: c.at, label: c.label, paths: c.files.map((f) => f.path) }));
  }

  async get(id: string): Promise<Checkpoint> {
    if (!ID.test(id)) throw new Error("unknown checkpoint");
    const raw = await readSealedText(this.rest, path.join(this.dir, `${id}.json`), "checkpoints", id);
    if (!raw) throw new Error("unknown checkpoint");
    return JSON.parse(raw) as Checkpoint;
  }

  /** Put every file back as it was; files that did not exist are removed. */
  async restore(id: string): Promise<{ restored: string[]; removed: string[] }> {
    const cp = await this.get(id);
    const restored: string[] = [];
    const removed: string[] = [];
    for (const f of cp.files) {
      if (f.existed) {
        await this.code.write(f.path, f.content);
        restored.push(f.path);
      } else {
        await this.code.remove(f.path);
        removed.push(f.path);
      }
    }
    return { restored, removed };
  }

  private async all(): Promise<Checkpoint[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const out: Checkpoint[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const raw = await readSealedText(this.rest, path.join(this.dir, n), "checkpoints", n.slice(0, -".json".length)).catch(() => null);
      if (!raw) continue;
      try {
        out.push(JSON.parse(raw) as Checkpoint);
      } catch {
        /* a broken file is skipped */
      }
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id.localeCompare(a.id)));
  }

  private async prune(): Promise<void> {
    const all = await this.all();
    for (const c of all.slice(KEEP)) await rm(path.join(this.dir, `${c.id}.json`), { force: true });
  }
}
