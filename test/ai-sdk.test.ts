import { describe, expect, it } from "vitest";

import { normalize, normalizeMany } from "../src/index.js";

// Shapes captured from generateText() with ai 6.0.356 and 7.1.23 and a stubbed
// provider response, after JSON.stringify.
const anthropicStep = {
  stepNumber: 0,
  model: { provider: "anthropic.messages", modelId: "claude-sonnet-5" },
  finishReason: "stop",
  usage: {
    inputTokens: 101550,
    inputTokenDetails: { noCacheTokens: 50, cacheReadTokens: 100000, cacheWriteTokens: 1500 },
    outputTokens: 8,
    outputTokenDetails: {},
    totalTokens: 101558,
    raw: { input_tokens: 50, output_tokens: 8, cache_creation_input_tokens: 1500, cache_read_input_tokens: 100000 }
  },
  response: { id: "m1", modelId: "claude-sonnet-5" }
};
const withUsage = (usage: object) => ({ ...anthropicStep, usage: { ...anthropicStep.usage, ...usage } });

describe("Vercel AI SDK", () => {
  it("names the real provider, not Bedrock, and does not add the cache tokens twice", () => {
    expect(normalize(anthropicStep)).toEqual({
      provider: "anthropic", model: "claude-sonnet-5", inputTokens: 101550, outputTokens: 8,
      operation: "chat", source: "ai-sdk", cacheReadTokens: 100000, cacheWriteTokens: 1500
    });
  });

  it("gives the same counts as the provider's own response", () => {
    const own = normalize({ type: "message", model: "claude-sonnet-5", usage: anthropicStep.usage.raw });
    expect({ ...normalize(anthropicStep), source: "anthropic" }).toEqual(own);
  });

  it("reads reasoning tokens and the model that answered", () => {
    expect(normalize({
      model: { provider: "openai.chat", modelId: "gpt-5.1" },
      response: { modelId: "gpt-5.1-2026" },
      usage: { inputTokens: 1200, inputTokenDetails: { noCacheTokens: 1000, cacheReadTokens: 200 },
        outputTokens: 340, outputTokenDetails: { textTokens: 244, reasoningTokens: 96 }, totalTokens: 1540 }
    })).toEqual({ provider: "openai", model: "gpt-5.1-2026", inputTokens: 1200, outputTokens: 340,
      operation: "chat", source: "ai-sdk", cacheReadTokens: 200, reasoningTokens: 96 });
  });

  it("reads a whole result with one step, with or without usage at the top", () => {
    expect(normalize({ steps: [anthropicStep] })).toEqual(normalize(anthropicStep));
    expect(normalize({ usage: anthropicStep.usage, steps: [anthropicStep] })).toEqual(normalize(anthropicStep));
  });

  it("rejects a result with several steps, and reads each step", () => {
    const steps = [anthropicStep, anthropicStep];
    expect(() => normalize({ usage: anthropicStep.usage, steps })).toThrow(/normalize each entry in steps/);
    expect(normalizeMany(steps).usage).toHaveLength(2);
  });

  it.each([
    ["amazon-bedrock", "aws.bedrock"], ["bedrock.anthropic.messages", "aws.bedrock"],
    ["azure.responses", "azure.ai.openai"], ["google.generative-ai", "gcp.gemini"],
    ["google.vertex.chat", "gcp.vertex_ai"], ["googleVertex.anthropic.messages", "gcp.vertex_ai"],
    ["bedrock-mantle.chat", "aws.bedrock"], ["azure.chat", "azure.ai.openai"], ["azure.completion", "azure.ai.openai"],
    ["cohere.chat", "cohere"], ["deepseek.chat", "deepseek"], ["perplexity", "perplexity"], ["openai.responses", "openai"], ["vertex.anthropic.messages", "gcp.vertex_ai"],
    ["mistral.chat", "mistral"], ["xai.responses", "x_ai"], ["groq.chat", "groq"],
    ["gateway", "gateway"], ["openai-like.chat", "openai-like.chat"]
  ])("names provider %s as %s", (name, expected) => {
    expect(normalize({ ...anthropicStep, model: { provider: name, modelId: "m" } }).provider).toBe(expected);
  });

  it("rejects a result that does not name its provider", () => {
    expect(() => normalize({ modelId: "gpt-5", usage: anthropicStep.usage })).toThrow(/does not name its provider/);
  });

  // ai 5 with @ai-sdk/anthropic 2, for a request with 10,500 input tokens.
  it("rejects SDK 5 usage, whose inputTokens may leave out cached tokens", () => {
    const usage = { inputTokens: 5000, outputTokens: 8, totalTokens: 5008, cachedInputTokens: 4000 };
    expect(() => normalize({ usage }, { model: "claude-sonnet-5" })).toThrow(/does not say whether inputTokens includes cached/);
  });

  // ai 6 with @ai-sdk/anthropic 2: the SDK cannot fill in noCacheTokens.
  it("rejects an SDK 5 provider package under a newer SDK", () => {
    expect(() => normalize(withUsage({ inputTokens: 5000, inputTokenDetails: { cacheReadTokens: 4000 }, totalTokens: 5008 })))
      .toThrow(/does not say whether inputTokens includes cached/);
  });

  it("rejects counts that do not add up, and calls the SDK leaves out", () => {
    expect(() => normalize(withUsage({ totalTokens: 1 }))).toThrow(/disagree with totalTokens/);
    expect(() => normalize(withUsage({ inputTokens: 50, totalTokens: 58 }))).toThrow(/disagree with inputTokens/);
  });

  it("rejects Google usage when the SDK left tokens out", () => {
    const google = (input: number, raw: object) => withUsage({ inputTokens: input, totalTokens: input + 8,
      inputTokenDetails: { noCacheTokens: input, cacheReadTokens: 0 }, raw });
    const gemini = { promptTokenCount: 5, toolUsePromptTokenCount: 3, candidatesTokenCount: 8, totalTokenCount: 16 };
    expect(() => normalize(google(5, gemini))).toThrow(/Google counted/);
    expect(normalize(google(8, gemini)).inputTokens).toBe(8);
    expect(() => normalize(google(5, { total_input_tokens: 5, total_tokens: 313 }))).toThrow(/Google counted/);
  });

  // ai 6.0.356 and 7.1.23 report 2,100 input tokens and no cache reads here.
  describe("Anthropic iterations", () => {
    const message = { type: "message", input_tokens: 100, output_tokens: 10 };
    const compaction = { type: "compaction", input_tokens: 2000, output_tokens: 300,
      cache_read_input_tokens: 50000, cache_creation_input_tokens: 700 };
    const step = (...iterations: object[]) => withUsage({ inputTokens: 2100, outputTokens: 310, totalTokens: 2410,
      inputTokenDetails: { noCacheTokens: 2100, cacheReadTokens: 0, cacheWriteTokens: 0 },
      raw: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations } });
    it("counts compaction the same way as the provider's own response", () => {
      const s = step(compaction, message);
      const own = normalize({ type: "message", model: "claude-sonnet-5", usage: s.usage.raw });
      expect(own).toMatchObject({ inputTokens: 52800, outputTokens: 310, cacheReadTokens: 50000, cacheWriteTokens: 700 });
      expect(normalize(s)).toEqual({ ...own, source: "ai-sdk" });
    });
    it.each(["advisor_message", "fallback_message", "future_kind"])("rejects %s", (type) => {
      expect(() => normalize(step(message, { ...compaction, type }))).toThrow(/usage.iterations/);
    });
    it("rejects compaction by another model", () => {
      expect(() => normalize(step(message, { ...compaction, model: "other" }))).toThrow(/more than one model/);
    });
  });

  it("uses the step's usage, because the top-level one differs between SDK versions", () => {
    const top = { ...anthropicStep.usage, inputTokens: 1, inputTokenDetails: { noCacheTokens: 1 }, totalTokens: 9 };
    expect(normalize({ usage: top, steps: [anthropicStep] }).inputTokens).toBe(101550);
  });

  it("is not ambiguous when the caller passes a Bedrock model id", () => {
    const model = "anthropic.claude-sonnet-5";
    expect(normalize({ ...anthropicStep, model: { provider: "amazon-bedrock", modelId: model } }, { model }).source).toBe("ai-sdk");
  });

  it("falls back to the requested model", () => {
    expect(normalize({ ...anthropicStep, response: undefined, model: { provider: "groq.chat", modelId: "asked" } }).model).toBe("asked");
  });

  it("rejects AI SDK usage forced through the Bedrock adapter", () => {
    expect(() => normalize(anthropicStep, { provider: "bedrock" })).toThrow(/leave out the provider option/);
    expect(() => normalize({ usage: { inputTokens: 800, outputTokens: 150, cachedInputTokens: 400 } }, { provider: "bedrock", model: "m" }))
      .toThrow(/leave out the provider option/);
  });

  it("rejects missing counts", () => {
    expect(() => normalize(withUsage({ outputTokens: undefined, totalTokens: undefined }))).toThrow(/could not extract/);
    expect(() => normalize({ usage: null, steps: [] }, { provider: "ai-sdk" })).toThrow();
  });
});

describe("Bedrock detection", () => {
  const usage = { inputTokens: 800, outputTokens: 150, totalTokens: 950 };
  it("rejects bare counts, which the AI SDK also writes", () => {
    expect(() => normalize({ modelId: "gpt-5", usage })).toThrow(/fit Bedrock, the Vercel AI SDK/);
    expect(() => normalize({ usage }, { model: "fallback" })).toThrow(/without more evidence/);
    expect(normalize({ usage }, { model: "m", provider: "bedrock" }).provider).toBe("aws.bedrock");
  });
  it.each([
    { output: { message: {} } }, { metrics: { latencyMs: 5 } }, { $metadata: {} },
    { modelId: "us.anthropic.claude-sonnet-5-v1:0" }, { modelId: "arn:aws:bedrock:us-east-1:1:inference-profile/x" }
  ])("accepts %o as evidence of Bedrock", (evidence) => {
    expect(normalize({ ...evidence, usage }, { model: "m" }).source).toBe("bedrock");
  });
  it.each(["gpt-5.1", "gemini-2.5-pro", "claude-sonnet-5", "o3", "hf.co/unsloth/gemma-3", "llama3.gguf", "my-gpt.openai.azure.com"])("does not take %s for a Bedrock id", (model) => {
    expect(() => normalize({ model, usage })).toThrow(/without more evidence/);
  });
});

describe("names shared with Bedrock", () => {
  it("rejects Claude usage in camelCase", () => {
    const usage = { inputTokens: 50, outputTokens: 8, cacheReadInputTokens: 100000, cacheCreationInputTokens: 1500 };
    expect(() => normalize({ model: "claude-sonnet-5", usage })).toThrow(/without more evidence/);
    expect(() => normalize({ model: "anthropic.claude-sonnet-5", usage })).toThrow(/not a Bedrock field/);
  });
  it("does not take stopReason or a cache read alone as proof", () => {
    expect(() => normalize({ model: "gpt-5", stopReason: "end_turn", usage: { inputTokens: 800, outputTokens: 150, cachedReadTokens: 400 } })).toThrow();
    expect(() => normalize({ model: "m", usage: { inputTokens: 8, outputTokens: 1, cacheReadInputTokens: 4 } })).toThrow();
  });
  it.each(["cacheWriteInputTokens", "cacheDetails"])("takes %s as proof", (key) => {
    const usage = { inputTokens: 8, outputTokens: 1, [key]: key === "cacheDetails" ? [] : 0 };
    expect(normalize({ model: "m", usage }).source).toBe("bedrock");
  });
});

describe("OpenAI format from other APIs", () => {
  it("rejects a total that holds tokens outside input and output", () => {
    expect(() => normalize({ model: "grok-4", usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 400,
      completion_tokens_details: { reasoning_tokens: 100 } } })).toThrow(/total_tokens is not input plus output/);
  });
});

describe("DeepSeek", () => {
  it("reports cache hits, which are already in the input", () => {
    expect(normalize({ object: "chat.completion", model: "deepseek-chat", usage: {
      prompt_tokens: 1000, completion_tokens: 50, prompt_cache_hit_tokens: 900, prompt_cache_miss_tokens: 100 } })
    ).toMatchObject({ inputTokens: 1000, cacheReadTokens: 900 });
  });
});
