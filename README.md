# agent-trace-normalizer

[![npm](https://img.shields.io/npm/v/agent-trace-normalizer)](https://www.npmjs.com/package/agent-trace-normalizer)
[![ci](https://github.com/mizcausevic-dev/agent-trace-normalizer/actions/workflows/ci.yml/badge.svg)](https://github.com/mizcausevic-dev/agent-trace-normalizer/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/agent-trace-normalizer)](LICENSE)

**The same field name means different things at different LLM providers.** `input_tokens` from OpenAI includes cached tokens. `input_tokens` from Anthropic does not. Add them up as they are and your token counts are wrong.

This library reads raw responses from **OpenAI, Anthropic, AWS Bedrock and Google Gemini** and returns one record whose counts mean the same thing for all four. It also reads results from the **Vercel AI SDK** (versions 6 and 7).

A request that reads 100,000 tokens from the prompt cache:

| | Input tokens |
|---|---|
| Anthropic's raw `input_tokens` | 50 |
| `normalize()` `inputTokens` | **100,050** |

```ts
import { normalize } from "agent-trace-normalizer";

normalize({
  type: "message",
  model: "claude-opus-4-7",
  usage: { input_tokens: 50, output_tokens: 8, cache_read_input_tokens: 100000, cache_creation_input_tokens: 0 }
});
// {
//   provider: "anthropic", model: "claude-opus-4-7",
//   inputTokens: 100050, outputTokens: 8,
//   operation: "chat", source: "anthropic",
//   cacheReadTokens: 100000, cacheWriteTokens: 0
// }
```

- **It does not guess.** A response that could belong to two providers is rejected, not labelled.
- **Nothing is invented.** A count the provider did not report is left out, not set to 0.
- **It stays local.** No network calls and no runtime dependencies.

It does not calculate prices. It gives your cost or tracing code counts it can trust. Provider names follow the OpenTelemetry GenAI convention.

Found a response it gets wrong? [Open an issue](https://github.com/mizcausevic-dev/agent-trace-normalizer/issues/new) with the `usage` object and remove anything private. That is the most useful contribution.

## Install

```bash
npm install -g agent-trace-normalizer@0.5.0   # CLI
npm install agent-trace-normalizer@0.5.0      # library
```

Requires Node ≥ 20.

**Upgrading to 0.5.0.** Bare `inputTokens` and `outputTokens` are no longer taken as AWS Bedrock, because the Vercel AI SDK and other tools use the same names. Pass `--provider bedrock` if your Bedrock records hold nothing but the counts. See [CHANGELOG](CHANGELOG.md).

**Upgrading to 0.4.2.** Versions 0.3.0 to 0.4.1 recorded current Anthropic responses as OpenAI and left out their cache tokens. Reprocess affected records from the raw responses. See [CHANGELOG](CHANGELOG.md).

**Upgrading to 0.4.0.** Check rejected records and compare a sample before recalculating historical costs. Gemini input now includes tool prompts. Output includes thoughts. Do not add the reasoning breakdown a second time.

## CLI

```bash
# normalize a mixed batch (auto-detect each)
agent-normalize responses.jsonl

# Bedrock omits the model in the body, supply it
agent-normalize bedrock.jsonl --provider bedrock --model anthropic.claude-3-5-sonnet
```

Input is a JSON array, single object, or JSONL of raw provider responses. Exit codes: `0` all normalized, `1` some records failed (reported on stderr), `2` usage/IO error.

## Library

```ts
import { normalize, normalizeMany } from "agent-trace-normalizer";

const usage = normalize(openaiResponse); // { provider, model, inputTokens, outputTokens, ... }

const { usage: records, errors } = normalizeMany(mixedBatch, { model: "fallback" });
// records: one uniform usage object per response, ready to price or export
```

With the Vercel AI SDK, normalize each step. A step is one model call, and it names its provider and model:

```ts
const result = await generateText({ model, prompt });
const { usage: records, errors } = normalizeMany(result.steps);
```

See [examples/agent-inspect.md](examples/agent-inspect.md) for a worked recipe mapping `normalize()` output onto [AgentInspect](https://github.com/rajudandigam/agent-inspect)'s token-usage shape, including the Anthropic cache-heavy example where inclusive-vs-exclusive input counting is visible in the numbers.

## Supported shapes

| Provider | Detected via | Tokens read from |
|---|---|---|
| OpenAI (Chat Completions) | `usage.prompt_tokens` / `completion_tokens` | same |
| OpenAI (Responses API / Agents SDK) | `object: "response"`, or `input_tokens_details` / `output_tokens_details.reasoning_tokens` present, + `usage.input_tokens` / `output_tokens` | same |
| Anthropic | `type: "message"`, or `cache_read_input_tokens` / `cache_creation_input_tokens` / `output_tokens_details.thinking_tokens` present, + `usage.input_tokens` / `output_tokens` | same, plus compaction entries in `usage.iterations` |
| Anthropic stream start | `type: "message_start"` with the message nested under `message` | `message.usage` |
| AWS Bedrock | `usage.inputTokens` + `outputTokens`, plus evidence of Bedrock: `output.message`, `metrics.latencyMs`, `$metadata`, `cacheWriteInputTokens`, `cacheDetails`, or a Bedrock model id such as `anthropic.claude-...` | same; model via `modelId` or `--model` |
| Google Gemini | `usageMetadata` | prompt plus tool prompts / candidates plus thoughts, model via `modelVersion` |
| Vercel AI SDK 6 and 7 | `usage.inputTokenDetails` | `usage`, provider via `model.provider`, model via `response.modelId` |

Token counts must be nonnegative safe integers. A `null` field is treated as absent. Invalid counts, inconsistent breakdowns and unsafe sums reject the record. Gemini usage follows [Google's total definition](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/GenerateContentResponse). When present, the reported total must agree. Model and operation labels must be nonblank, at most 512 UTF-16 code units, and free of control, formatting and line separator characters. CLI forced output replaces a regular file atomically in a trusted directory and refuses symlinks.

A response that fits more than one provider is rejected. Force one with `--provider` / the `provider` option, and supply a fallback `model` when the response body omits it.

Anthropic's Messages API and OpenAI's Responses/Agents usage share the names `input_tokens`, `output_tokens` and `output_tokens_details`. Telling them apart takes evidence that only one of them gives: `object: "response"`, `input_tokens_details` or `reasoning_tokens` for OpenAI; `type: "message"`, a cache count or `thinking_tokens` for Anthropic. With no such evidence, or with evidence for both, the record is rejected. Pass `provider` to decide. See [CHANGELOG](CHANGELOG.md).

### Limits

- **Vercel AI SDK 5.** Its `inputTokens` includes cached tokens for some providers and leaves them out for Anthropic, and the result does not say which, so it is rejected. So is a provider package made for SDK 5 when a newer SDK runs it. Normalize the provider's own response instead. SDK 5 keeps it in `step.response.body` for `generateText`, but not for streams.
- **Vercel AI SDK results with several steps.** Normalize each entry in `steps`. The top-level `usage` covers the last step in SDK 6 and all steps in SDK 7.
- **Vercel AI SDK without steps.** `generateObject` results do not name the provider. Add it: `normalize({ ...result, usage: result.usage, model: { provider, modelId } })`.
- **Vercel AI SDK zeros.** Some SDK providers write 0 for a count the provider did not report. This library cannot tell the two apart.
- **APIs that copy OpenAI's format.** Their own responses are recorded with provider `openai`, because the response does not say who sent it. A response whose `total_tokens` is not input plus output is rejected: some of these APIs count reasoning outside the output. The Vercel AI SDK names the provider package it used, which can also be a gateway.
- **Anthropic compaction.** The top-level counts leave out compaction, so its tokens are added from `usage.iterations`, as [Anthropic's docs](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold#understanding-usage) describe.
- **Anthropic responses billed to two models.** An advisor call or a server-side fallback can bill a second model in the same response. One record holds one model, so these are rejected. To record them, normalize each entry on its own: `normalize({ type: "message", model: entry.model ?? response.model, usage: entry })`.
- **Anthropic streams.** The `message_start` event reports the output count at the start of the stream, not the final one. Use the final message from the SDK, or the counts in the last `message_delta`, for billing.
- **Gemini without `candidatesTokenCount`.** Google's docs do not say what a missing count means (for example on a blocked prompt), so the record is rejected instead of being read as 0.

### Cache and reasoning tokens

When a provider reports them, the normalized record also carries:

- `cacheReadTokens`, input tokens served from a prompt cache at a discounted rate (OpenAI, Anthropic, Bedrock, Gemini)
- `cacheWriteTokens`, input tokens written to a prompt cache, billed at a premium (Anthropic, Bedrock, OpenAI)
- `reasoningTokens`, output tokens spent on internal reasoning (OpenAI, Anthropic, Gemini)

All three are already included in `inputTokens`/`outputTokens`; they're broken out because they bill at different rates than plain input/output. Omitted entirely when the provider doesn't report them.

This is a real design point, not a formality: OpenAI's own `input_tokens`/`output_tokens` already include cached and reasoning tokens, but Anthropic's `input_tokens` and Bedrock's `inputTokens` do not, per each vendor's own docs (`total = cache_read + cache_creation + input_tokens`). This library adds the cache tokens back in for Anthropic and Bedrock so `inputTokens` means the same thing across every provider, matching the OpenTelemetry GenAI semantic convention this package targets. Versions before 0.3.0 passed Anthropic's and Bedrock's `input_tokens`/`inputTokens` straight through, undercounting total input on any cache-heavy request from those two providers, see [CHANGELOG](CHANGELOG.md).

## Integrations

### AgentInspect

[AgentInspect](https://github.com/rajudandigam/agent-inspect) is maintained by [rajudandigam](https://github.com/rajudandigam). The field-mapping recipe in [examples/agent-inspect.md](examples/agent-inspect.md) maps `normalize()` output to AgentInspect's `PersistedTokenUsage` for all four supported providers. Checked against `agent-inspect@7.0.3`.

## Maintainers

Release steps are in [RELEASING.md](RELEASING.md).

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright M Causevic.

Versions through 0.2.2 were published under AGPL-3.0-or-later; that grant can't be retracted, so anyone already depending on one of those versions under AGPL terms keeps that license for that version. Every version from 0.3.0 onward is Apache-2.0.
