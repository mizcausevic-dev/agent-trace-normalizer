import { describe, it, expect } from "vitest";

import { normalize } from "../src/normalize.js";
import type { RawResponse } from "../src/types.js";

const anthropicUsage = {
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 2051 },
  cache_creation_input_tokens: 2051,
  cache_read_input_tokens: 2051,
  input_tokens: 2095,
  output_tokens: 503
};
const anthropicMessage = (usage: Record<string, unknown>): RawResponse => ({
  id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", usage
});

describe("Anthropic output_tokens_details", () => {
  it.each([{ thinking_tokens: 120 }, { thinking_tokens: 0 }, {}, null, undefined])(
    "stays Anthropic with cache tokens counted when the field is %j", (details) => {
      const u = normalize(anthropicMessage({ ...anthropicUsage, output_tokens_details: details }));
      expect(u).toMatchObject({
        provider: "anthropic", source: "anthropic",
        inputTokens: 6197, outputTokens: 503, cacheReadTokens: 2051, cacheWriteTokens: 2051
      });
      expect(u.reasoningTokens).toBe(details?.thinking_tokens);
    });

  it("recognizes a bare usage object by thinking_tokens or a cache count", () => {
    expect(normalize({ model: "claude-x", usage: {
      input_tokens: 5, output_tokens: 9, output_tokens_details: { thinking_tokens: 4 } } })
    ).toMatchObject({ provider: "anthropic", reasoningTokens: 4 });
    expect(normalize({ model: "claude-x", usage: anthropicUsage })).toMatchObject({ provider: "anthropic" });
  });

  it("rejects thinking tokens above the output total", () => {
    expect(() => normalize(anthropicMessage({
      input_tokens: 1, output_tokens: 2, output_tokens_details: { thinking_tokens: 3 } }))).toThrow(/exceeds total/);
  });
});

describe("shapes that fit more than one provider", () => {
  const base = { input_tokens: 10, output_tokens: 5 };
  it.each([
    ["type message with OpenAI input details", { type: "message", usage: { ...base, input_tokens_details: { cached_tokens: 1 } } }],
    ["type message with reasoning_tokens", { type: "message", usage: { ...base, output_tokens_details: { reasoning_tokens: 1 } } }],
    ["object response with an Anthropic cache count", { object: "response", usage: { ...base, cache_read_input_tokens: 1 } }],
    ["object response with thinking_tokens", { object: "response", usage: { ...base, output_tokens_details: { thinking_tokens: 1 } } }],
    ["both reasoning and thinking tokens", { usage: { ...base, output_tokens_details: { thinking_tokens: 1, reasoning_tokens: 1 } } }],
    ["OpenAI usage plus Gemini usageMetadata", {
      usage: { prompt_tokens: 1, completion_tokens: 1 }, usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }]
  ])("throws on %s", (_name, body) => {
    expect(() => normalize({ model: "m", ...body })).toThrow(/more than one provider/);
  });

  it.each([null, {}, { other: 1 }])("throws on a bare output_tokens_details of %j", (details) => {
    expect(() => normalize({ model: "m", usage: { ...base, output_tokens_details: details } })).toThrow(/no adapter/);
  });

  it("uses the provider the caller names", () => {
    const mixed = { model: "m", type: "message", usage: {
      ...base, input_tokens_details: { cached_tokens: 1 }, cache_read_input_tokens: 7 } };
    expect(normalize(mixed, { provider: "openai" })).toMatchObject({ provider: "openai", inputTokens: 10, cacheReadTokens: 1 });
    expect(normalize(mixed, { provider: "anthropic" })).toMatchObject({ provider: "anthropic", inputTokens: 17, cacheReadTokens: 7 });
  });
});

describe("null means absent", () => {
  it("Anthropic", () => {
    const u = normalize(anthropicMessage({
      cache_creation: null, cache_creation_input_tokens: null, cache_read_input_tokens: null,
      input_tokens: 10, output_tokens: 5, output_tokens_details: null, iterations: null, server_tool_use: null }));
    expect(u).toEqual({ provider: "anthropic", source: "anthropic", model: "claude-opus-5-5",
      inputTokens: 10, outputTokens: 5, operation: "chat" });
  });
  it("OpenAI, Bedrock and Gemini detail fields", () => {
    expect(normalize({ model: "m", usage: { prompt_tokens: 1, completion_tokens: 2,
      prompt_tokens_details: { cached_tokens: null }, completion_tokens_details: { reasoning_tokens: null } } })
    ).not.toHaveProperty("cacheReadTokens");
    expect(normalize({ modelId: "m", metrics: { latencyMs: 5 }, usage: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: null } })
    ).toMatchObject({ inputTokens: 1 });
    expect(normalize({ modelVersion: "m", usageMetadata: {
      promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: null, totalTokenCount: null } })
    ).toMatchObject({ outputTokens: 2 });
  });
  it("a null model uses the fallback", () => {
    expect(normalize({ model: null, usage: { prompt_tokens: 1, completion_tokens: 2 } }, { model: "f" }).model).toBe("f");
  });
  it("null required counts still reject the record", () => {
    expect(() => normalize({ model: "m", usage: { prompt_tokens: null, completion_tokens: 1 } })).toThrow();
    expect(() => normalize(anthropicMessage({ input_tokens: 1, output_tokens: null }))).toThrow();
  });
});

describe("Anthropic message_start", () => {
  it("reads usage and model from the nested message", () => {
    expect(normalize({ type: "message_start", message: anthropicMessage({
      input_tokens: 2679, cache_creation_input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 3 }) })
    ).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", inputTokens: 2779, outputTokens: 3, cacheReadTokens: 100 });
  });
});

describe("OpenAI cache_write_tokens", () => {
  it("reports writes from the Responses API without adding them to the input again", () => {
    expect(normalize({ object: "response", model: "gpt-5.6", usage: {
      input_tokens: 12000, output_tokens: 300, input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000 } } })
    ).toMatchObject({ provider: "openai", inputTokens: 12000, cacheReadTokens: 4000, cacheWriteTokens: 7000 });
  });
  it("reports writes from Chat Completions", () => {
    expect(normalize({ object: "chat.completion", model: "gpt-5.6", usage: {
      prompt_tokens: 2000, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 1900 } } })
    ).toMatchObject({ inputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 1900 });
  });
  it("rejects reads plus writes above the input total", () => {
    expect(() => normalize({ object: "response", model: "m", usage: {
      input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 6, cache_write_tokens: 6 } } })).toThrow(/exceeds total/);
  });
});

describe("Anthropic usage.iterations", () => {
  const message = { type: "message", input_tokens: 23000, output_tokens: 1000 };
  const compaction = { type: "compaction", input_tokens: 180000, output_tokens: 3500 };
  const top = { input_tokens: 23000, output_tokens: 1000 };

  it("adds compaction to the top-level totals", () => {
    expect(normalize(anthropicMessage({ ...top, iterations: [compaction, message] })))
      .toMatchObject({ inputTokens: 203000, outputTokens: 4500 });
  });
  it("counts a compaction-only response, whose top-level totals are zero", () => {
    expect(normalize(anthropicMessage({ input_tokens: 0, output_tokens: 0,
      iterations: [{ type: "compaction", input_tokens: 144, output_tokens: 276 }] })))
      .toMatchObject({ inputTokens: 144, outputTokens: 276 });
  });
  it("adds compaction cache tokens and keeps top-level ones", () => {
    expect(normalize(anthropicMessage({ ...top, cache_read_input_tokens: 500, iterations: [
      { ...compaction, cache_read_input_tokens: 40, cache_creation_input_tokens: 2 }, { ...message, cache_read_input_tokens: 500 }] })))
      .toMatchObject({ inputTokens: 203542, cacheReadTokens: 540, cacheWriteTokens: 2 });
  });
  it("does not count message iterations twice", () => {
    expect(normalize(anthropicMessage({ input_tokens: 30, output_tokens: 12, iterations: [
      { type: "message", input_tokens: 10, output_tokens: 5, model: null },
      { type: "message", input_tokens: 20, output_tokens: 7, model: "claude-opus-5-5" }] })))
      .toMatchObject({ inputTokens: 30, outputTokens: 12 });
    expect(normalize(anthropicMessage({ ...top, iterations: [] }))).toMatchObject({ inputTokens: 23000 });
  });
  it("accepts a sticky fallback served by the reported model", () => {
    expect(normalize(anthropicMessage({ ...top, iterations: [
      { ...message, type: "fallback_message", model: "claude-opus-5-5" }] }))).toMatchObject({ inputTokens: 23000 });
  });
  it("rejects usage billed to a second model, even when the provider is named", () => {
    const advisor = anthropicMessage({ ...top, iterations: [
      message, { type: "advisor_message", model: "claude-opus-5-6", input_tokens: 823, output_tokens: 1612 }] });
    const fallback = anthropicMessage({ input_tokens: 412, output_tokens: 264, iterations: [
      { type: "message", model: "claude-fable-5", input_tokens: 535, output_tokens: 0 },
      { type: "fallback_message", model: "claude-opus-5-5", input_tokens: 412, output_tokens: 264 }] });
    for (const r of [advisor, fallback]) {
      expect(() => normalize(r)).toThrow(/more than one model/);
      expect(() => normalize(r, { provider: "anthropic" })).toThrow(/more than one model/);
    }
  });
  it("each entry of a two-model response can be normalized on its own", () => {
    const entry = { type: "advisor_message", model: "claude-opus-5-6", input_tokens: 823, output_tokens: 1612 };
    expect(normalize({ type: "message", model: entry.model, usage: entry }))
      .toMatchObject({ model: "claude-opus-5-6", inputTokens: 823, outputTokens: 1612 });
  });
  it.each([
    ["not an array", {}],
    ["an unknown entry type", [message, { type: "new_kind", input_tokens: 1, output_tokens: 1 }]],
    ["an entry without counts", [message, { type: "compaction" }]],
    ["a non-object entry", [null]],
    ["totals that disagree", [{ ...message, input_tokens: 1 }]],
    ["a compaction with no named model beside a fallback", [
      compaction, { ...message, type: "fallback_message", model: "claude-opus-5-5" }]]
  ])("rejects iterations with %s", (_name, iterations) => {
    expect(() => normalize(anthropicMessage({ ...top, iterations }))).toThrow(/iterations/);
  });
});

describe("Gemini without candidatesTokenCount", () => {
  it("rejects the record and names the adapter", () => {
    expect(() => normalize({ modelVersion: "gemini-3-pro", usageMetadata: {
      promptTokenCount: 10, thoughtsTokenCount: 7, totalTokenCount: 17 } })).toThrow(/gemini.*could not extract/);
  });
});
