import type { Evidence, EvidenceKind, Permission, Risk, Score } from "../types.js";

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: JsonSchemaObject;
  /** Permission the Score must hold for this tool to run. */
  permission: Permission;
  /** Static risk, or a classifier that inspects the input (and may look at live state). */
  risk: Risk | ((input: Record<string, unknown>) => Risk | Promise<Risk>);
}

export interface ToolContext {
  runId: string;
  stepId: string;
  runDir: string;
  /** Save a file with the run (evidence, handoff state), by path relative to the run. */
  putFile(rel: string, data: Uint8Array | string): Promise<void>;
  addEvidence(e: { kind: EvidenceKind; label: string; content?: string; path?: string }): Evidence;
  /** The run's allow and block lists, for tools that reach further hosts than their input names (redirects). */
  hosts?: Score["hosts"];
}

export interface ToolImage {
  base64: string;
  mediaType: "image/png" | "image/jpeg";
}

export interface ToolOutput {
  text: string;
  image?: ToolImage;
  /** Set when the tool ran but did not succeed; returned to the model as an error result. */
  isError?: boolean;
}

/** A capability Architect can play. */
export interface Instrument {
  name: string;
  description: string;
  tools: ToolSpec[];
  execute(tool: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>;
  /** Standing instructions this instrument contributes to the prompts (project rule files). */
  rules?(ctx?: Pick<ToolContext, "runId">): Promise<string>;
  /** Called when a run is packaged for a person to take over. */
  handoff?(ctx: ToolContext): Promise<Record<string, string>>;
  /** Called when a run stops performing (any final status, including handed off), to free per-run resources. */
  endRun?(runId: string, status: string): Promise<void>;
  dispose?(): Promise<void>;
}

export class ToolInputError extends Error {}

/** Minimal JSON-schema check for model-supplied tool input (required keys + primitive types). */
export function validateInput(schema: JsonSchemaObject, input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ToolInputError("tool input must be a JSON object");
  }
  const obj = input as Record<string, unknown>;
  for (const key of schema.required ?? []) {
    if (!(key in obj)) throw new ToolInputError(`missing required field "${key}"`);
  }
  for (const [key, value] of Object.entries(obj)) {
    // Own properties only: "constructor" or "__proto__" must not pass as declared fields.
    const prop = (Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined) as { type?: string; enum?: unknown[] } | undefined;
    if (!prop) {
      if (schema.additionalProperties === false) throw new ToolInputError(`unknown field "${key}"`);
      continue;
    }
    if (prop.type && value !== null && value !== undefined) {
      const actual = Array.isArray(value) ? "array" : typeof value;
      const expected = prop.type === "integer" ? "number" : prop.type;
      if (actual !== expected) throw new ToolInputError(`field "${key}" must be ${prop.type}`);
    }
    if (prop.enum && !prop.enum.includes(value)) {
      throw new ToolInputError(`field "${key}" must be one of ${prop.enum.join(", ")}`);
    }
  }
  return obj;
}
