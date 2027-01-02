import type {
  NormalizedUsage,
  NormalizeOptions,
  ProviderId,
  RawResponse
} from "./types.js";

const obj = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

function num(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined; // Providers send null for "not reported".
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new Error("token count must be a non-negative safe integer");
  }
  return v;
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim() || v.length > 512 ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)) {
    throw new Error("invalid model or operation label");
  }
  return v;
}

/** Whether `o` itself holds `key` with a value; null counts as absent. */
const has = (o: Record<string, unknown> | undefined, key: string): boolean =>
  o !== undefined && Object.hasOwn(o, key) && o[key] !== undefined && o[key] !== null;

export interface Adapter {
  id: ProviderId;
  /** True when this adapter recognizes the response shape. */
  detect(r: RawResponse, opts?: NormalizeOptions): boolean;
  /** Extract usage; returns undefined if required fields are missing. */
  extract(r: RawResponse, opts: NormalizeOptions): NormalizedUsage | undefined;
}

type Extras = Partial<Pick<NormalizedUsage, "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens">>;

function build(
  id: ProviderId,
  provider: string,
  model: string | undefined,
  input: number | undefined,
  output: number | undefined,
  opts: NormalizeOptions,
  extras: Extras = {}
): NormalizedUsage | undefined {
  const fallback = str(opts.model);
  const m = model ?? fallback;
  const operation = str(opts.operation) ?? "chat";
  if (m === undefined || input === undefined || output === undefined) return undefined;
  // Validate the sum as well as each component.
  num(input + output);
  if ((extras.cacheReadTokens ?? 0) + (extras.cacheWriteTokens ?? 0) > input ||
      (extras.reasoningTokens ?? 0) > output) {
    throw new Error("token detail exceeds total");
  }
  const usage: NormalizedUsage = {
    provider,
    model: m,
    inputTokens: input,
    outputTokens: output,
    operation,
    source: id
  };
  if (extras.cacheReadTokens !== undefined) usage.cacheReadTokens = extras.cacheReadTokens;
  if (extras.cacheWriteTokens !== undefined) usage.cacheWriteTokens = extras.cacheWriteTokens;
  if (extras.reasoningTokens !== undefined) usage.reasoningTokens = extras.reasoningTokens;
  return usage;
}

export const openai: Adapter = {
  id: "openai",
  detect: (r) => {
    const u = obj(r.usage);
    if (has(u, "prompt_tokens") || has(u, "completion_tokens")) return true; // Chat Completions
    // The Responses API and Agents SDK share input_tokens, output_tokens and
    // output_tokens_details with Anthropic, so only the envelope or a field
    // that OpenAI alone reports identifies this shape.
    if (!has(u, "input_tokens") || !has(u, "output_tokens")) return false;
    return (
      r.object === "response" ||
      has(u, "input_tokens_details") ||
      has(obj(u?.output_tokens_details), "reasoning_tokens")
    );
  },
  extract: (r, opts) => {
    const u = obj(r.usage) ?? {};
    const input = num(u.prompt_tokens) ?? num(u.input_tokens);
    const output = num(u.completion_tokens) ?? num(u.output_tokens);
    // Chat Completions nests these under prompt/completion_tokens_details;
    // the Responses API nests them under input/output_tokens_details.
    // DeepSeek reports cache reads in a field of its own, also in the input total.
    const inputDetails = obj(u.prompt_tokens_details) ?? obj(u.input_tokens_details);
    const outputDetails = obj(u.completion_tokens_details) ?? obj(u.output_tokens_details);
    // Some APIs that copy this format leave reasoning tokens out of the output count but not the total.
    const total = num(u.total_tokens);
    if (total !== undefined && input !== undefined && output !== undefined && total !== input + output) {
      throw new Error("total_tokens is not input plus output, so a count is missing or outside both");
    }
    return build("openai", "openai", str(r.model), input, output, opts, {
      // Reads and writes do not overlap, and both are already in the input total.
      cacheReadTokens: num(inputDetails?.cached_tokens) ?? num(u.prompt_cache_hit_tokens),
      cacheWriteTokens: num(inputDetails?.cache_write_tokens),
      reasoningTokens: num(outputDetails?.reasoning_tokens)
    });
  }
};

/** A message_start stream event carries the message, with its usage, one level down. */
const anthropicBody = (r: RawResponse): Record<string, unknown> =>
  (r.type === "message_start" ? obj(r.message) : undefined) ?? r;

interface AnthropicCounts {
  input: number;
  output: number;
  cacheRead: number | undefined;
  cacheWrite: number | undefined;
}

/** `input` excludes cache tokens, as Anthropic reports it. */
function anthropicCounts(u: Record<string, unknown>): AnthropicCounts | undefined {
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  return { input, output, cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
}

const addCounts = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

/**
 * Add the billed iterations that the top-level totals leave out. The top level
 * covers message iterations only: compaction and advisor calls are extra.
 */
function withIterations(top: AnthropicCounts, iterations: unknown, model: string | undefined): AnthropicCounts {
  if (iterations === undefined || iterations === null) return top;
  if (!Array.isArray(iterations)) throw new Error("usage.iterations must be an array");
  if (iterations.length === 0) return top;
  const entries = iterations.map((entry) => {
    const e = obj(entry);
    const counts = e && anthropicCounts(e);
    if (!counts) throw new Error("usage.iterations has an entry without token counts");
    return { type: e.type, model: str(e.model), counts };
  });
  // After a fallback, an entry with no model may belong to either model.
  const fellBack = entries.some((e) => e.type === "fallback_message");
  const total = { ...top };
  let input = 0;
  let output = 0;
  for (const { type, model: billed, counts: c } of entries) {
    if (c.input + c.output + (c.cacheRead ?? 0) + (c.cacheWrite ?? 0) === 0) continue;
    const included = type === "message" || type === "fallback_message";
    if (!included && type !== "compaction" && type !== "advisor_message") {
      throw new Error("usage.iterations has an unknown entry type");
    }
    if (billed === undefined ? fellBack || type === "advisor_message" : billed !== model) {
      throw new Error("usage.iterations bills more than one model; normalize each entry with its own model");
    }
    if (included) {
      input += c.input;
      output += c.output;
    } else {
      total.input += c.input;
      total.output += c.output;
      total.cacheRead = addCounts(total.cacheRead, c.cacheRead);
      total.cacheWrite = addCounts(total.cacheWrite, c.cacheWrite);
    }
  }
  if (input !== top.input || output !== top.output) {
    throw new Error("usage.iterations disagrees with the top-level token counts");
  }
  return total;
}

export const anthropic: Adapter = {
  id: "anthropic",
  detect: (r) => {
    const body = anthropicBody(r);
    const u = obj(body.usage);
    // OpenAI's Responses usage has the same input_tokens/output_tokens names,
    // so this needs evidence that only Anthropic gives. A bare pair of counts
    // is ambiguous and is rejected.
    if (!has(u, "input_tokens") || !has(u, "output_tokens")) return false;
    return (
      body.type === "message" ||
      body.type === "message_start" ||
      has(u, "cache_read_input_tokens") ||
      has(u, "cache_creation_input_tokens") ||
      has(obj(u?.output_tokens_details), "thinking_tokens")
    );
  },
  extract: (r, opts) => {
    const body = anthropicBody(r);
    const u = obj(body.usage) ?? {};
    const top = anthropicCounts(u);
    if (!top) return undefined;
    const model = str(body.model);
    const { input, output, cacheRead, cacheWrite } = withIterations(top, u.iterations, model ?? str(opts.model));
    // Anthropic's input_tokens excludes cache tokens:
    // total_input_tokens = cache_read_input_tokens + cache_creation_input_tokens + input_tokens.
    // https://platform.claude.com/docs/en/build-with-claude/prompt-caching
    return build("anthropic", "anthropic", model, input + (cacheRead ?? 0) + (cacheWrite ?? 0), output, opts, {
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      // Covers the message iterations; compaction entries report no breakdown.
      reasoningTokens: num(obj(u.output_tokens_details)?.thinking_tokens)
    });
  }
};

/** True for count names that the Vercel AI SDK writes and Bedrock does not. */
const isAiSdkUsage = (u: Record<string, unknown> | undefined): boolean =>
  ["inputTokenDetails", "outputTokenDetails", "cachedInputTokens", "reasoningTokens"].some((key) => has(u, key));

// An ARN, or a Bedrock model id: an optional region group, then the vendor.
const BEDROCK_MODEL =
  /^(arn:aws[a-z-]*:bedrock:|((us|us-gov|eu|ap|apac|jp|au|ca|global)\.)?(ai21|amazon|anthropic|cohere|deepseek|google|meta|minimax|mistral|moonshot|moonshotai|nvidia|openai|qwen|writer|zai)\.[a-z])/;

export const bedrock: Adapter = {
  id: "bedrock",
  detect: (r, opts) => {
    const u = obj(r.usage);
    // Other tools use inputTokens and outputTokens too, the Vercel AI SDK among
    // them, so this needs evidence that only Bedrock gives.
    if (!has(u, "inputTokens") || !has(u, "outputTokens") || isAiSdkUsage(u)) return false;
    return (
      has(u, "cacheWriteInputTokens") ||
      has(u, "cacheDetails") ||
      has(r, "$metadata") ||
      has(obj(r.metrics), "latencyMs") ||
      has(obj(r.output), "message") ||
      [r.modelId, r.model, opts?.model].some((m) => typeof m === "string" && BEDROCK_MODEL.test(m))
    );
  },
  extract: (r, opts) => {
    const u = obj(r.usage) ?? {};
    if (isAiSdkUsage(u)) {
      throw new Error("this is AI SDK usage, not a Bedrock response; leave out the provider option");
    }
    // Bedrock has no such field. Tools that report Claude usage in camelCase do.
    if (has(u, "cacheCreationInputTokens")) {
      throw new Error("cacheCreationInputTokens is not a Bedrock field; normalize the provider's own response instead");
    }
    const rawInput = num(u.inputTokens);
    const cacheRead = num(u.cacheReadInputTokens);
    const cacheWrite = num(u.cacheWriteInputTokens);
    // Bedrock Converse's inputTokens excludes cache tokens:
    // total input tokens = inputTokens + cacheReadInputTokens + cacheWriteInputTokens.
    // https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
    const input = rawInput === undefined ? undefined : rawInput + (cacheRead ?? 0) + (cacheWrite ?? 0);
    return build(
      "bedrock",
      "aws.bedrock",
      str(r.modelId) ?? str(r.model),
      input,
      num(u.outputTokens),
      opts,
      {
        // Converse API prompt caching (camelCase, matching the rest of this shape).
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite
      }
    );
  }
};

export const gemini: Adapter = {
  id: "gemini",
  detect: (r) => !!obj(r.usageMetadata),
  extract: (r, opts) => {
    const u = obj(r.usageMetadata) ?? {};
    const prompt = num(u.promptTokenCount);
    const candidates = num(u.candidatesTokenCount);
    const tools = num(u.toolUsePromptTokenCount) ?? 0;
    const thoughts = num(u.thoughtsTokenCount);
    const total = num(u.totalTokenCount);
    // Google does not document what a missing candidatesTokenCount means, so it is not read as 0.
    if (prompt === undefined || candidates === undefined) return undefined;
    const input = prompt + tools;
    const output = candidates + (thoughts ?? 0);
    if (total !== undefined && total !== input + output) {
      throw new Error("Gemini usage details disagree with totalTokenCount");
    }
    return build(
      "gemini",
      "gcp.gemini",
      str(r.modelVersion) ?? str(r.model),
      input,
      output,
      opts,
      {
        cacheReadTokens: num(u.cachedContentTokenCount),
        // Thinking-model internal reasoning tokens.
        reasoningTokens: thoughts
      }
    );
  }
};

/** AI SDK provider names, by prefix, and the OpenTelemetry name for each. */
const AI_SDK_PROVIDERS: Array<[string, string]> = [
  ["amazon-bedrock", "aws.bedrock"],
  ["bedrock", "aws.bedrock"],
  ["bedrock-mantle", "aws.bedrock"],
  ["azure.chat", "azure.ai.openai"],
  ["azure.completion", "azure.ai.openai"],
  ["azure.responses", "azure.ai.openai"],
  ["google.generative-ai", "gcp.gemini"],
  ["google.vertex", "gcp.vertex_ai"],
  ["googleVertex", "gcp.vertex_ai"],
  ["vertex", "gcp.vertex_ai"],
  ["mistral", "mistral"],
  ["xai", "x_ai"],
  ["anthropic", "anthropic"],
  ["cohere", "cohere"],
  ["deepseek", "deepseek"],
  ["groq", "groq"],
  ["openai", "openai"],
  ["perplexity", "perplexity"]
];

/** The OpenTelemetry name, or the SDK's own name when there is no known match. */
function aiSdkProvider(name: string): string {
  return AI_SDK_PROVIDERS.find(([prefix]) => name === prefix || name.startsWith(`${prefix}.`))?.[1] ?? name;
}

/**
 * A generateText result keeps one entry per model call in `steps`. What its own
 * `usage` covers changed between SDK versions: the last step in 6, all steps in 7.
 */
function aiSdkStep(r: RawResponse): Record<string, unknown> {
  if (!Array.isArray(r.steps) || r.steps.length === 0) return r;
  if (r.steps.length > 1) {
    throw new Error("AI SDK result has more than one step; normalize each entry in steps");
  }
  return obj(r.steps[0]) ?? r;
}

export const aiSdk: Adapter = {
  id: "ai-sdk",
  detect: (r) => {
    const steps: unknown[] = Array.isArray(r.steps) ? r.steps : [];
    return isAiSdkUsage(obj(r.usage)) || steps.some((step) => isAiSdkUsage(obj(obj(step)?.usage)));
  },
  extract: (r, opts) => {
    const step = aiSdkStep(r);
    const u = obj(step.usage) ?? {};
    const details = obj(u.inputTokenDetails);
    const outputDetails = obj(u.outputTokenDetails);
    const raw = obj(u.raw);
    const input = num(u.inputTokens);
    const output = num(u.outputTokens);
    if (input === undefined || output === undefined) return undefined;
    // SDK 5, and SDK 5 provider packages under a newer SDK, count cached tokens
    // in inputTokens for some providers but not for others (Anthropic). Only
    // noCacheTokens settles it, and those versions do not set it.
    const uncached = num(details?.noCacheTokens);
    if (uncached === undefined) {
      throw new Error(
        "usage without noCacheTokens (as in AI SDK 5) does not say whether inputTokens includes cached tokens; normalize the provider's own response instead"
      );
    }
    const counts: AnthropicCounts = {
      input: uncached, output, cacheRead: num(details?.cacheReadTokens), cacheWrite: num(details?.cacheWriteTokens)
    };
    if (uncached + (counts.cacheRead ?? 0) + (counts.cacheWrite ?? 0) !== input) {
      throw new Error("AI SDK inputTokenDetails disagree with inputTokens");
    }
    const total = num(u.totalTokens);
    if (total !== undefined && total !== input + output) {
      throw new Error("AI SDK usage details disagree with totalTokens");
    }
    // Some versions of the Google provider leave tool prompt tokens out.
    const googleTotal = num(raw?.totalTokenCount) ?? (has(raw, "total_input_tokens") ? num(raw?.total_tokens) : undefined);
    if (googleTotal !== undefined && googleTotal !== input + output) {
      throw new Error("the AI SDK left out tokens that Google counted; normalize the provider's own response instead");
    }
    const provider = str(obj(step.model)?.provider);
    if (provider === undefined) {
      throw new Error("AI SDK result does not name its provider; normalize a step, or add model: { provider, modelId }");
    }
    // The model that answered, then the one that was asked for.
    const model = str(obj(step.response)?.modelId) ?? str(obj(step.model)?.modelId);
    // For Anthropic compaction the SDK leaves out the cache tokens, so count it from the raw usage.
    const rawCounts = raw && Array.isArray(raw.iterations) && raw.iterations.length > 0 ? anthropicCounts(raw) : undefined;
    const c = rawCounts ? withIterations(rawCounts, raw?.iterations, model ?? str(opts.model)) : counts;
    return build("ai-sdk", aiSdkProvider(provider), model, c.input + (c.cacheRead ?? 0) + (c.cacheWrite ?? 0), c.output, opts, {
      cacheReadTokens: c.cacheRead,
      cacheWriteTokens: c.cacheWrite,
      reasoningTokens: num(outputDetails?.reasoningTokens)
    });
  }
};

// Order does not matter: a response that more than one adapter detects is rejected.
export const adapters: Adapter[] = [aiSdk, anthropic, bedrock, gemini, openai];
