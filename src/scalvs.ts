/**
 * SCALVS agents inside Architect.
 *
 * SCALVS (scalvs.app) is Infinitum's AI workforce platform: build agents that research, write,
 * code, sell and operate for you. Architect already hands coding work to a SCALVS agent on the
 * owner's OpenClaw gateway (@scalvs / @scalus, see src/openclaw). This module brings SCALVS's
 * Agent Studio idea into Architect directly: the same six agent templates, each a persona that
 * seeds a task with a role, standing instructions, the Instruments it should use and a default
 * autonomy. Picking one in the composer starts an ordinary Architect run — the plan, the gate,
 * verification and evidence are unchanged — but shaped by the persona, so a person can staff a
 * job with "a Researcher" or "a Coder" the way they would on SCALVS.
 *
 * This is not a new product: the templates mirror the SCALVS Agent Studio catalogue.
 *
 * SCALVS agents also carry persistent memory (src/memory.ts): shared user facts and per-agent facts,
 * recalled into a run when the agent is staffed, so a bot remembers what it learned between jobs.
 */
import type { Autonomy, Permission } from "./types.js";

export interface ScalvsAgent {
  /** Stable id used in the API and the composer. */
  id: string;
  /** Display name, as in SCALVS Agent Studio. */
  name: string;
  /** One line describing what this agent does for you. */
  tagline: string;
  /** The persona's standing instructions, prepended to the person's task when the run composes. */
  instructions: string;
  /** Instruments the persona should lean on (hints for the planner, within the account ceiling). */
  instruments: string[];
  /** The smallest permissions the persona usually needs (the plan may ask for fewer). */
  permissions: Permission[];
  /** Default autonomy for the persona; a person can still override it with the mode switch. */
  autonomy: Autonomy;
}

/**
 * The SCALVS Agent Studio catalogue: Researcher, Writer, Coder, Sales rep, Operator, Support.
 * Kept faithful to the SCALVS product; Architect executes each as a normal, gated run.
 */
export const SCALVS_AGENTS: ScalvsAgent[] = [
  {
    id: "researcher",
    name: "Researcher",
    tagline: "Finds, reads and summarises sources, then answers with citations.",
    instructions:
      "You are a SCALVS Researcher. Gather information from the web and the workspace, weigh the sources, and " +
      "produce a clear, cited answer. Prefer primary sources, note disagreement between sources, and never present " +
      "a claim you could not point to. Record each source as evidence.",
    instruments: ["browser", "http", "workspace"],
    permissions: ["browser", "workspace.read", "http.read"],
    autonomy: "accompaniment",
  },
  {
    id: "writer",
    name: "Writer",
    tagline: "Drafts and edits documents in your voice, grounded in your material.",
    instructions:
      "You are a SCALVS Writer. Draft or edit the requested document, grounded in the files and facts you are given. " +
      "Match the requested tone and length, keep structure clean, and never invent facts or quotes. Save the result " +
      "to the workspace and show the diff.",
    instruments: ["workspace", "http"],
    permissions: ["workspace.read", "workspace.write", "http.read"],
    autonomy: "accompaniment",
  },
  {
    id: "coder",
    name: "Coder",
    tagline: "Implements changes across the codebase, runs the tests, fixes what fails.",
    instructions:
      "You are a SCALVS Coder, Infinitum's coding agent. Implement the change across the files it touches, following the " +
      "project's existing style and conventions. Run the build and the tests, read the output, and fix what fails before " +
      "you finish. Keep the diff tight and explain what you changed. Do not push, deploy or publish without approval.",
    instruments: ["workspace", "http"],
    permissions: ["workspace.read", "workspace.write", "shell", "http.read"],
    autonomy: "accompaniment",
  },
  {
    id: "sales",
    name: "Sales rep",
    tagline: "Researches accounts and drafts outreach and follow-ups for your approval.",
    instructions:
      "You are a SCALVS Sales rep. Research the account or prospect, then draft outreach, replies or follow-ups that a " +
      "person will review before anything is sent. Be specific and honest; never send, submit or commit on anyone's " +
      "behalf — leave every send as a draft for approval.",
    instruments: ["browser", "http", "workspace", "ecosystem"],
    permissions: ["browser", "workspace.read", "workspace.write", "http.read"],
    autonomy: "accompaniment",
  },
  {
    id: "operator",
    name: "Operator",
    tagline: "Drives web apps and tools to get routine work done, pausing at anything risky.",
    instructions:
      "You are a SCALVS Operator. Carry out the task by driving the browser and the workspace, step by step, with " +
      "evidence at each stage. Pause for a person before anything irreversible — a submit, a payment, a send or a " +
      "delete. Prefer the most direct route and confirm the outcome before you report it done.",
    instruments: ["browser", "workspace", "http", "ecosystem"],
    permissions: ["browser", "workspace.read", "http.read"],
    autonomy: "accompaniment",
  },
  {
    id: "support",
    name: "Support",
    tagline: "Triages issues, reproduces them, and drafts a resolution with the evidence.",
    instructions:
      "You are a SCALVS Support agent. Understand the issue, reproduce it where you can, and draft a resolution or a " +
      "reply with the evidence behind it. Link the cause to the fix. Never close, refund or message a customer without a " +
      "person's approval — leave those as drafts.",
    instruments: ["workspace", "browser", "http", "ecosystem"],
    permissions: ["workspace.read", "browser", "http.read"],
    autonomy: "accompaniment",
  },
];

export function scalvsAgent(id: string): ScalvsAgent | undefined {
  return SCALVS_AGENTS.find((a) => a.id === id);
}

/** Build the goal for a run started from a SCALVS agent: the persona's instructions, then the task. */
export function scalvsGoal(agent: ScalvsAgent, task: string): string {
  return `${agent.instructions}\n\nTask: ${task.trim()}`;
}

/** The catalogue as the API and the composer show it (no raw instructions). */
export function scalvsCatalogue(): Array<Omit<ScalvsAgent, "instructions">> {
  return SCALVS_AGENTS.map(({ instructions: _i, ...rest }) => rest);
}
