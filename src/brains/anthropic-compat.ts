/**
 * A Brain for any Anthropic Messages API endpoint (api.anthropic.com or a compatible gateway) over plain
 * fetch: x-api-key + anthropic-version. Architect's neutral format is already Anthropic-shaped, so
 * history and tool calls pass straight through.
 */
import { ScoreDraftSchema, type Brain, type ComposeResult, type ContentBlock, type TurnRequest, type TurnResult } from "../brain.js";
import { z } from "zod";
import { chargeError, pricedUsage, sumUsage, type TurnUsage } from "../usage.js";
import { DRAFT_EXAMPLE, ModelCallError, extractJson, isSchemaEcho, unwrapDraft } from "./openai.js";

export interface AnthropicCompatOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  headers?: Record<string, string>;
  maxTokens?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface AResponse {
  model?: string;
  content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  error?: { message?: string };
}

export class AnthropicCompatBrain implements Brain {
  readonly model: string;
  private f: typeof fetch;
  constructor(private opts: AnthropicCompatOptions) {
    this.model = opts.model;
    this.f = opts.fetch ?? fetch;
  }

  /** https://host or https://host/v1 both work. */
  static url(baseUrl: string, path: string): string {
    const b = baseUrl.replace(/\/+$/, "");
    return `${b.endsWith("/v1") ? b : `${b}/v1`}${path}`;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      ...(this.opts.apiKey ? { "x-api-key": this.opts.apiKey } : {}),
      ...this.opts.headers,
    };
  }

  private async send(body: Record<string, unknown>): Promise<{ res: AResponse; usage: TurnUsage }> {
    let http: Response;
    try {
      http = await this.f(AnthropicCompatBrain.url(this.opts.baseUrl, "/messages"), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model: this.model, max_tokens: this.opts.maxTokens ?? 8_000, ...body }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 180_000),
      });
    } catch (err) {
      throw new ModelCallError(`${this.model}: ${err instanceof Error ? err.message : err}`);
    }
    const text = await http.text();
    let res: AResponse;
    try {
      res = text ? (JSON.parse(text) as AResponse) : {};
    } catch {
      throw new ModelCallError(`${this.model}: non-JSON response (HTTP ${http.status})`, http.status);
    }
    if (!http.ok) throw new ModelCallError(`${this.model}: HTTP ${http.status} ${res.error?.message ?? http.statusText}`, http.status);
    const u = res.usage ?? {};
    const usage: TurnUsage = {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    };
    // Anthropic itself bills: leave the cost to the price table so spending limits work.
    const billed = new URL(AnthropicCompatBrain.url(this.opts.baseUrl, "/messages")).hostname === "api.anthropic.com";
    return { res, usage: billed ? usage : { ...usage, costUsd: 0 } };
  }

  async turn(req: TurnRequest): Promise<TurnResult> {
    const tools = req.tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.input_schema }));
    const { res, usage } = await this.send({ system: req.system, messages: req.messages, ...(tools.length ? { tools } : {}) });
    const content = (res.content ?? []).filter((c) => c.type === "text" || c.type === "tool_use") as unknown as ContentBlock[];
    if (res.stop_reason === "refusal") return { content: [], stop_reason: "refusal", usage, model: res.model ?? this.model };
    return { content, stop_reason: res.stop_reason ?? "end_turn", usage, model: res.model ?? this.model };
  }

  async compose(system: string, prompt: string): Promise<ComposeResult> {
    const sys = `${system}\n\nReply with only a JSON object matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(ScoreDraftSchema))}\nSame shape as this example: ${JSON.stringify(DRAFT_EXAMPLE)}`;
    const messages: Array<{ role: "user" | "assistant"; content: string }> = [{ role: "user", content: prompt }];
    let last = "";
    let spent: TurnUsage | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      let reply: { res: AResponse; usage: TurnUsage };
      try {
        reply = await this.send({ system: sys, messages });
      } catch (err) {
        throw chargeError(err, spent && pricedUsage(spent, this.model));
      }
      const { res, usage } = reply;
      spent = sumUsage(spent, usage);
      const text = (res.content ?? []).map((c) => c.text ?? "").join("");
      try {
        const parsed = extractJson(text);
        if (isSchemaEcho(parsed)) throw new Error("you returned the JSON Schema itself");
        return { draft: ScoreDraftSchema.parse(unwrapDraft(parsed)), usage: spent, model: res.model ?? this.model };
      } catch (err) {
        last = err instanceof Error ? err.message.slice(0, 300) : String(err);
        messages.push({ role: "assistant", content: text || "{}" }, { role: "user", content: `That was not valid: ${last}. Reply with only the corrected JSON object.` });
      }
    }
    throw chargeError(new ModelCallError(`${this.model}: could not produce a valid Score (${last})`), spent && pricedUsage(spent, this.model));
  }

  /** GET /models for "auto" discovery. */
  async list(): Promise<string[]> {
    const res = await this.f(AnthropicCompatBrain.url(this.opts.baseUrl, "/models?limit=100"), { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { data?: Array<{ id?: string }> }).data?.map((m) => m.id ?? "").filter(Boolean) ?? [];
  }
}
