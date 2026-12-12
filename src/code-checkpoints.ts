/**
 * Checkpoints for the coding IDE, like Cursor's "restore checkpoint": before Architect writes
 * accepted AI changes, it saves the files as they were, so a person can roll the project back.
 * Kept as JSON under <project>/.architect/checkpoints (a folder the tree, search and git skip).
 */
import { randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { readSealedText, writeSealedText, type AtRest } from "./crypto/atrest.js";
import type { CodebaseService } from "./code.js";

export interface Checkpoint {
  id: string;
  at: string;
  label: string;
  /** `encoding: "base64"` marks a file that is not UTF-8 text. */
  files: Array<{ path: string; existed: boolean; content: string; encoding?: "base64" }>;
}

const KEEP = 50;
export const MAX_CHECKPOINT_FILES = 200;
const ID = /^cp_[0-9a-f]{12}$/;

export class CheckpointStore {
  private dir: string;
  constructor(private code: CodebaseService, private rest?: AtRest) {
    this.dir = path.join(code.root, ".architect", "checkpoints");
  }

  /** Save the current contents of these files (missing files are remembered as missing). */
  async save(paths: string[], label = "Before AI changes"): Promise<Checkpoint> {
    const files: Checkpoint["files"] = [];
    const unique = [...new Set(paths)];
    // Saving only some of them would let a restore "succeed" and lose the rest for good.
    if (unique.length > MAX_CHECKPOINT_FILES) throw new Error(`a checkpoint holds at most ${MAX_CHECKPOINT_FILES} files (got ${unique.length})`);
    for (const p of unique) {
      const full = await this.code.resolve(p);
      // Only a missing file counts as missing: restoring would delete one that merely failed to read.
      const bytes = await readFile(full).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      const binary = bytes !== null && !isUtf8(bytes);
      files.push({
        path: this.code.rel(full),
        existed: bytes !== null,
        content: bytes?.toString(binary ? "base64" : "utf8") ?? "",
        ...(binary ? { encoding: "base64" as const } : {}),
      });
    }
    const cp: Checkpoint = { id: `cp_${randomBytes(6).toString("hex")}`, at: new Date().toISOString(), label: label.slice(0, 120), files };
    await mkdir(this.dir, { recursive: true });
    // Checkpoints hold earlier file contents (an AI-excluded .env among them): git must never list
    // them as new files, or the diff and code review would show those contents.
    await writeFile(path.join(path.dirname(this.dir), ".gitignore"), "*\n", { flag: "wx" }).catch(() => {});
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
        // Exactly the saved bytes: going through code.write would adopt the current line endings.
        const full = await this.code.resolve(f.path);
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, Buffer.from(f.content, f.encoding ?? "utf8"));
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
