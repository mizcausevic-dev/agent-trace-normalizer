import { symlinkSync, readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, it, expect } from "vitest";

import { normalize, normalizeMany } from "../src/normalize.js";
import { parseResponses, run } from "../src/cli.js";
import * as api from "../src/index.js";
import type { RawResponse } from "../src/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const responses = (): RawResponse[] =>
  parseResponses(readFileSync(join(here, "..", "fixtures", "responses.jsonl"), "utf8"));

describe("auto-detection", () => {
  it("normalizes an OpenAI response", () => {
    const u = normalize({ model: "gpt-4o", usage: { prompt_tokens: 10, completion_tokens: 5 } });
    expect(u).toMatchObject({ provider: "openai", model: "gpt-4o", inputTokens: 10, outputTokens: 5, source: "openai" });
  });

  it("throws on a bare input_tokens/output_tokens payload with no marker either way", () => {
    // v0.2.x silently defaulted this shape to anthropic (a catch-all
    // fallback). Anthropic's and OpenAI's Responses/Agents usage share the
    // same key names, so with no positive evidence for either side this is
    // genuinely ambiguous. v0.3.0 throws instead of guessing a price table;
    // see "still normalizes a genuine Anthropic response carrying
    // type: message" below and the CHANGELOG for the migration note.
    expect(() => normalize({ model: "claude-opus-4-7", usage: { input_tokens: 20, output_tokens: 8 } })).toThrow(
      /no adapter recognized/
    );
  });

  it("normalizes a Bedrock response using the --model fallback", () => {
    const u = normalize({ usage: { inputTokens: 30, outputTokens: 9 } }, { model: "anthropic.claude-3" });
    expect(u).toMatchObject({ provider: "aws.bedrock", model: "anthropic.claude-3", inputTokens: 30, source: "bedrock" });
  });

  it("normalizes a Gemini response", () => {
    const u = normalize({ modelVersion: "gemini-2.5-pro", usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12 } });
    expect(u).toMatchObject({ provider: "gcp.gemini", model: "gemini-2.5-pro", inputTokens: 40, outputTokens: 12, source: "gemini" });
  });

  it("normalizes an OpenAI Responses API response, not Anthropic", () => {
    // Responses API usage uses input_tokens/output_tokens — the same key
    // names Anthropic uses. object: "response" is what disambiguates it.
    const u = normalize({
      object: "response",
      model: "gpt-5",
      usage: { input_tokens: 500, output_tokens: 120 }
    });
    expect(u).toMatchObject({ provider: "openai", model: "gpt-5", inputTokens: 500, outputTokens: 120, source: "openai" });
  });

  it("normalizes a marker-less OpenAI Agents/Responses usage object as openai, not anthropic", () => {
    // The exact shape from the review: no object: "response" envelope (the
    // OpenAI Agents SDK's usage object carries none), but
    // input_tokens_details/output_tokens_details are Anthropic-impossible
    // key names, which alone is enough to identify it as OpenAI. v0.2.x
    // silently mislabeled this anthropic and dropped both cache and
    // reasoning tokens with no error.
    const u = normalize({
      model: "gpt-5-mini",
      usage: {
        input_tokens: 2000,
        output_tokens: 500,
        input_tokens_details: { cached_tokens: 1800 },
        output_tokens_details: { reasoning_tokens: 400 }
      }
    });
    expect(u).toMatchObject({
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 2000,
      outputTokens: 500,
      source: "openai",
      cacheReadTokens: 1800,
      reasoningTokens: 400
    });
  });

  it("still normalizes a genuine Anthropic response carrying type: message", () => {
    const u = normalize({
      type: "message",
      role: "assistant",
      model: "claude-opus-4-7",
      usage: { input_tokens: 20, output_tokens: 8 }
    });
    expect(u).toMatchObject({ provider: "anthropic", inputTokens: 20, outputTokens: 8, source: "anthropic" });
  });

  it("breaks out OpenAI cache-read and reasoning tokens (Chat Completions)", () => {
    const u = normalize({
      model: "gpt-5",
      usage: {
        prompt_tokens: 500,
        completion_tokens: 200,
        prompt_tokens_details: { cached_tokens: 300 },
        completion_tokens_details: { reasoning_tokens: 80 }
      }
    });
    expect(u).toMatchObject({ cacheReadTokens: 300, reasoningTokens: 80 });
  });

  it("breaks out OpenAI cache-read and reasoning tokens (Responses API)", () => {
    const u = normalize({
      object: "response",
      model: "gpt-5",
      usage: {
        input_tokens: 500,
        output_tokens: 200,
        input_tokens_details: { cached_tokens: 300 },
        output_tokens_details: { reasoning_tokens: 80 }
      }
    });
    expect(u).toMatchObject({ cacheReadTokens: 300, reasoningTokens: 80 });
  });

  it("breaks out Anthropic cache read/write tokens and makes input_tokens inclusive", () => {
    // Anthropic's own doc example shape: cache_read far exceeds input_tokens,
    // which is exactly the case the old (20/15/5) fixture couldn't expose --
    // 15+5=20 was numerically indistinguishable from the inclusive reading.
    const u = normalize({
      type: "message",
      model: "claude-opus-4-7",
      usage: { input_tokens: 50, output_tokens: 8, cache_read_input_tokens: 100000, cache_creation_input_tokens: 0 }
    });
    expect(u).toMatchObject({ inputTokens: 100050, cacheReadTokens: 100000, cacheWriteTokens: 0 });
  });

  it("breaks out Bedrock cache read/write tokens and makes inputTokens inclusive", () => {
    const u = normalize(
      { usage: { inputTokens: 30, outputTokens: 9, cacheReadInputTokens: 50000, cacheWriteInputTokens: 4 } },
      { model: "anthropic.claude-3" }
    );
    expect(u).toMatchObject({ inputTokens: 50034, cacheReadTokens: 50000, cacheWriteTokens: 4 });
  });

  it("golden invariant: inputTokens/outputTokens never fall below their cache/reasoning breakdown", () => {
    const cases: RawResponse[] = [
      { model: "gpt-5", usage: { prompt_tokens: 500, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 300 }, completion_tokens_details: { reasoning_tokens: 80 } } },
      { type: "message", model: "claude-opus-4-7", usage: { input_tokens: 50, output_tokens: 8, cache_read_input_tokens: 100000, cache_creation_input_tokens: 0 } },
      { usage: { inputTokens: 30, outputTokens: 9, cacheReadInputTokens: 50000, cacheWriteInputTokens: 4 } , modelId: "anthropic.claude-3" },
      { modelVersion: "gemini-2.5-pro", usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12, cachedContentTokenCount: 20, thoughtsTokenCount: 6 } }
    ];
    for (const c of cases) {
      const u = normalize(c);
      expect(u.inputTokens).toBeGreaterThanOrEqual((u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0));
      expect(u.outputTokens).toBeGreaterThanOrEqual(u.reasoningTokens ?? 0);
    }
  });

  it("breaks out Gemini cache-read and reasoning tokens", () => {
    const u = normalize({
      modelVersion: "gemini-2.5-pro",
      usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12, cachedContentTokenCount: 20, thoughtsTokenCount: 6 }
    });
    expect(u).toMatchObject({ cacheReadTokens: 20, reasoningTokens: 6 });
  });

  it("omits cache/reasoning fields entirely when the provider doesn't report them", () => {
    const u = normalize({ model: "gpt-4o", usage: { prompt_tokens: 10, completion_tokens: 5 } });
    expect(u).not.toHaveProperty("cacheReadTokens");
    expect(u).not.toHaveProperty("cacheWriteTokens");
    expect(u).not.toHaveProperty("reasoningTokens");
  });

  it("stamps operation default chat and honours an override", () => {
    expect(normalize({ model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 } }).operation).toBe("chat");
    expect(
      normalize({ model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 } }, { operation: "embeddings" }).operation
    ).toBe("embeddings");
  });
});

describe("errors", () => {
  it("throws on a non-object response", () => {
    expect(() => normalize(null as unknown as RawResponse)).toThrow(/must be an object/);
  });

  it("throws when no adapter recognizes the shape", () => {
    expect(() => normalize({ foo: "bar" })).toThrow(/no adapter recognized/);
  });

  it("throws when Bedrock has no model and no fallback", () => {
    expect(() => normalize({ usage: { inputTokens: 1, outputTokens: 1 } })).toThrow(/no adapter|extract/);
  });

  it("forced provider that can't extract throws", () => {
    expect(() => normalize({ foo: 1 }, { provider: "openai" })).toThrow(/could not extract/);
  });

  it("forced provider overrides detection", () => {
    // openai usage shape, but force anthropic -> anthropic adapter can't read it
    expect(() => normalize({ usage: { prompt_tokens: 1, completion_tokens: 1 } }, { provider: "anthropic" })).toThrow();
  });

  it("rejects an invalid forced provider instead of resolving Object.prototype", () => {
    // opts.provider is typed as ProviderId, but nothing stops a plain-JS
    // caller from bypassing that at runtime. byId's null prototype means
    // byId["__proto__"] is undefined, not Object.prototype.
    expect(() =>
      normalize({ usage: { prompt_tokens: 1, completion_tokens: 1 } }, {
        provider: "__proto__" as unknown as "openai"
      })
    ).toThrow(/not a supported adapter/);
  });
});

describe("normalizeMany", () => {
  const result = normalizeMany(responses(), { model: "fallback-model" });

  it("normalizes a mixed batch across providers", () => {
    expect(result.usage).toHaveLength(8);
    expect(result.usage.map((u) => u.source).sort()).toEqual([
      "anthropic", "anthropic", "bedrock", "bedrock", "gemini", "gemini", "openai", "openai"
    ]);
    expect(result.errors).toHaveLength(0);
  });

  it("collects per-item errors without throwing", () => {
    const r = normalizeMany([{ ok: 1 }, { model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 } }]);
    expect(r.usage).toHaveLength(1);
    expect(r.errors).toEqual([{ index: 0, message: expect.stringContaining("no adapter") }]);
  });

  it("throws on non-array input", () => {
    expect(() => normalizeMany({} as unknown as RawResponse[])).toThrow(/array/);
  });
});

describe("parseResponses", () => {
  it("parses array / object / jsonl", () => {
    expect(parseResponses('[{"a":1}]')).toHaveLength(1);
    expect(parseResponses('{"a":1}')).toHaveLength(1);
    expect(parseResponses('{"a":1}\n{"b":2}')).toHaveLength(2);
  });
  it("parses a pretty-printed single object, not just single-line", () => {
    // Used to be misrouted to the JSONL branch by a newline check.
    const pretty = JSON.stringify({ model: "m", usage: { prompt_tokens: 1, completion_tokens: 1 } }, null, 2);
    expect(parseResponses(pretty)).toHaveLength(1);
  });
  it("throws on a bad jsonl line", () => {
    expect(() => parseResponses('{"a":1}\n{oops')).toThrow(/line 2/);
  });
  it("reports the correct line number when blank lines are present", () => {
    expect(() => parseResponses('{"a":1}\n\n{oops')).toThrow(/line 3/);
  });
  it("never leaks payload content in a parse error", () => {
    try {
      parseResponses('{"a":1}\n{"secret":"sk-FAKE1234567890",oops}');
      throw new Error("expected parseResponses to throw");
    } catch (e) {
      expect((e as Error).message).not.toContain("sk-FAKE1234567890");
      expect((e as Error).message).toMatch(/invalid JSON on line 2/);
    }
  });
});

describe("CLI run()", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "atn-cli-test-"));
  const srcFile = join(tmpDir, "in.jsonl");
  writeFileSync(srcFile, '{"model":"m","usage":{"prompt_tokens":1,"completion_tokens":1}}\n', "utf8");

  it("writes to --out and refuses to overwrite without --force", () => {
    const outFile = join(tmpDir, "out.json");
    expect(run([srcFile, "--out", outFile])).toBe(0);
    expect(existsSync(outFile)).toBe(true);
    // Second run without --force must fail loudly, not silently overwrite.
    expect(run([srcFile, "--out", outFile])).toBe(2);
    expect(run([srcFile, "--out", outFile, "--force"])).toBe(0);
  });

  it("exits 2, not 1, when --out cannot be written", () => {
    const badPath = join(tmpDir, "does-not-exist-dir", "out.json");
    expect(run([srcFile, "--out", badPath])).toBe(2);
  });

  it("rejects a flag value that looks like another flag instead of silently swallowing it", () => {
    expect(run([srcFile, "--model", "--out"])).toBe(2);
  });

  it("treats a source filename after -- as positional, not a flag", () => {
    const dashFile = join(tmpDir, "-weird.jsonl");
    writeFileSync(dashFile, '{"model":"m","usage":{"prompt_tokens":1,"completion_tokens":1}}\n', "utf8");
    expect(run(["--", dashFile])).toBe(0);
  });
});

describe("public API", () => {
  it("re-exports the surface", () => {
    expect(typeof api.normalize).toBe("function");
    expect(typeof api.normalizeMany).toBe("function");
    expect(api.adapters.map((a) => a.id)).toContain("anthropic");
  });
});

describe("usage integrity", () => {
  const valid = { model: "m", usage: { prompt_tokens: 3, completion_tokens: 2 } };
  it.each([-1, 1.5, 1e308, NaN, "1", null])("rejects invalid counts %s", (n) => {
    expect(() => normalize({ ...valid, usage: { ...valid.usage, prompt_tokens: n } })).toThrow();
    expect(() => normalize({ model: "m", type: "message",
      usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: n } })).toThrow();
  });
  it("checks arithmetic, breakdown and option boundaries", () => {
    expect(() => normalize({ model: "m", usage: { inputTokens: Number.MAX_SAFE_INTEGER,
      outputTokens: 0, cacheWriteInputTokens: 1 } })).toThrow();
    expect(() => normalize({ ...valid, usage: { ...valid.usage,
      completion_tokens_details: { reasoning_tokens: 3 } } })).toThrow();
    for (const model of ["x\nx", "x".repeat(513), " ", 2]) {
      expect(() => normalize({ ...valid, model })).toThrow();
    }
    for (const option of [null, { model: 5 }, { operation: false }, { provider: ["openai"] }]) {
      expect(() => normalize(valid, option as never)).toThrow();
    }
  });
  it("accounts for Gemini tool prompts and thoughts once and reconciles reported totals", () => {
    const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 5,
      cachedContentTokenCount: 5, thoughtsTokenCount: 20, toolUsePromptTokenCount: 3, totalTokenCount: 38 };
    expect(normalize({ model: "m", usageMetadata })).toMatchObject({
      inputTokens: 13, outputTokens: 25, reasoningTokens: 20, cacheReadTokens: 5
    });
    expect(() => normalize({ model: "m", usageMetadata: { ...usageMetadata, totalTokenCount: 15 } })).toThrow();
  });
  it("reports a rejected CLI record with nonzero status", () => {
    const file = join(mkdtempSync(join(tmpdir(), "atn-")), "input.json");
    writeFileSync(file, JSON.stringify({ model: "m", usage: { inputTokens: -1, outputTokens: 0 } }));
    expect(run([file])).toBe(1);
  });
  it.skipIf(process.platform === "win32")("refuses symlinks even with --force", () => {
    const dir = mkdtempSync(join(tmpdir(), "atn-"));
    const file = join(dir, "input.json");
    const link = join(dir, "output");
    writeFileSync(file, JSON.stringify(valid));
    symlinkSync(file, link);
    expect(run([file, "--out", link, "--force"])).toBe(2);
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(valid));
  });
});
