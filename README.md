# agent-trace-normalizer

Normalize raw LLM provider responses — **OpenAI, Anthropic, AWS Bedrock, Google Gemini** — into one canonical usage record. It's the adapter front-end for GenAI cost and tracing: point it at whatever your providers return, get back a uniform `{ provider, model, inputTokens, outputTokens }` you can meter, bill, or trace.

The record shape is made for an exporter that turns normalized usage records into cost-annotated OpenTelemetry GenAI spans.

## Why

Every provider reports token usage in a different shape: OpenAI uses `usage.prompt_tokens` / `completion_tokens`, Anthropic uses `usage.input_tokens` / `output_tokens`, Bedrock uses camelCase `usage.inputTokens` / `outputTokens`, Gemini buries it in `usageMetadata.promptTokenCount` / `candidatesTokenCount`. Any team running more than one model ends up writing the same brittle extraction code. This library does it once, auto-detecting the shape, and emits a record aligned to the OpenTelemetry GenAI `provider.name` convention — so the rest of your cost/observability pipeline is provider-agnostic.

## Install

```bash
npm install -g agent-trace-normalizer@0.4.2   # CLI
npm install agent-trace-normalizer@0.4.2      # library
```

Requires Node ≥ 20.

**Upgrading to 0.4.2.** Versions 0.3.0 to 0.4.1 recorded current Anthropic responses as OpenAI and left out their cache tokens. Reprocess affected records from the raw responses. See [CHANGELOG](CHANGELOG.md).

**Upgrading to 0.4.0.** Check rejected records and compare a sample before recalculating historical costs. Gemini input now includes tool prompts. Output includes thoughts. Do not add the reasoning breakdown a second time.

## CLI

```bash
# normalize a mixed batch (auto-detect each)
agent-normalize responses.jsonl

# Bedrock omits the model in the body — supply it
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

See [examples/agent-inspect.md](examples/agent-inspect.md) for a worked recipe mapping `normalize()` output onto [AgentInspect](https://github.com/rajudandigam/agent-inspect)'s token-usage shape, including the Anthropic cache-heavy example where inclusive-vs-exclusive input counting is visible in the numbers.

## Supported shapes

| Provider | Detected via | Tokens read from |
|---|---|---|
| OpenAI (Chat Completions) | `usage.prompt_tokens` / `completion_tokens` | same |
| OpenAI (Responses API / Agents SDK) | `object: "response"`, or `input_tokens_details` / `output_tokens_details.reasoning_tokens` present, + `usage.input_tokens` / `output_tokens` | same |
| Anthropic | `type: "message"`, or `cache_read_input_tokens` / `cache_creation_input_tokens` / `output_tokens_details.thinking_tokens` present, + `usage.input_tokens` / `output_tokens` | same, plus compaction entries in `usage.iterations` |
| Anthropic stream start | `type: "message_start"` with the message nested under `message` | `message.usage` |
| AWS Bedrock | `usage.inputTokens` + `outputTokens` (camelCase) | same; model via `modelId` or `--model` |
| Google Gemini | `usageMetadata` | prompt plus tool prompts / candidates plus thoughts, model via `modelVersion` |

Token counts must be nonnegative safe integers. A `null` field is treated as absent. Invalid counts, inconsistent breakdowns and unsafe sums reject the record. Gemini usage follows [Google's total definition](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/GenerateContentResponse). When present, the reported total must agree. Model and operation labels must be nonblank, at most 512 UTF-16 code units, and free of control, formatting and line separator characters. CLI forced output replaces a regular file atomically in a trusted directory and refuses symlinks.

A response that fits more than one provider is rejected. Force one with `--provider` / the `provider` option, and supply a fallback `model` when the response body omits it.

Anthropic's Messages API and OpenAI's Responses/Agents usage share the names `input_tokens`, `output_tokens` and `output_tokens_details`. Telling them apart takes evidence that only one of them gives: `object: "response"`, `input_tokens_details` or `reasoning_tokens` for OpenAI; `type: "message"`, a cache count or `thinking_tokens` for Anthropic. With no such evidence, or with evidence for both, the record is rejected. Pass `provider` to decide. See [CHANGELOG](CHANGELOG.md).

### Limits

- **Anthropic compaction.** The top-level counts leave out compaction, so its tokens are added from `usage.iterations`, as [Anthropic's docs](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold#understanding-usage) describe.
- **Anthropic responses billed to two models.** An advisor call or a server-side fallback can bill a second model in the same response. One record holds one model, so these are rejected. To record them, normalize each entry on its own: `normalize({ type: "message", model: entry.model ?? response.model, usage: entry })`.
- **Anthropic streams.** The `message_start` event reports the output count at the start of the stream, not the final one. Use the final message from the SDK, or the counts in the last `message_delta`, for billing.
- **Gemini without `candidatesTokenCount`.** Google's docs do not say what a missing count means (for example on a blocked prompt), so the record is rejected instead of being read as 0.

### Cache and reasoning tokens

When a provider reports them, the normalized record also carries:

- `cacheReadTokens` — input tokens served from a prompt cache at a discounted rate (OpenAI, Anthropic, Bedrock, Gemini)
- `cacheWriteTokens` — input tokens written to a prompt cache, billed at a premium (Anthropic, Bedrock, OpenAI)
- `reasoningTokens` — output tokens spent on internal reasoning (OpenAI, Anthropic, Gemini)

All three are already included in `inputTokens`/`outputTokens`; they're broken out because they bill at different rates than plain input/output. Omitted entirely when the provider doesn't report them.

This is a real design point, not a formality: OpenAI's own `input_tokens`/`output_tokens` already include cached and reasoning tokens, but Anthropic's `input_tokens` and Bedrock's `inputTokens` do not, per each vendor's own docs (`total = cache_read + cache_creation + input_tokens`). This library adds the cache tokens back in for Anthropic and Bedrock so `inputTokens` means the same thing across every provider, matching the OpenTelemetry GenAI semantic convention this package targets. Versions before 0.3.0 passed Anthropic's and Bedrock's `input_tokens`/`inputTokens` straight through, undercounting total input on any cache-heavy request from those two providers, see [CHANGELOG](CHANGELOG.md).

## Integrations

### AgentInspect

[AgentInspect](https://github.com/rajudandigam/agent-inspect) is maintained by [rajudandigam](https://github.com/rajudandigam). The field-mapping recipe in [examples/agent-inspect.md](examples/agent-inspect.md) maps `normalize()` output to AgentInspect's `PersistedTokenUsage` for all four supported providers. It targets `agent-inspect@6.29.1`.

## Releasing

For maintainers. Pushing a `v*` tag runs [`.github/workflows/publish.yml`](.github/workflows/publish.yml): `verify` and `rebuild` build the tag independently, `publish` publishes to npm with provenance only when both tarballs have the same sha256, `verify-public` checks the npm record and its provenance, and `release` creates the GitHub Release.

1. On `main`, set `package.json` `version` and rename `## Unreleased` in `CHANGELOG.md` to `## vX.Y.Z` (the workflow uses that section as the Release notes and stops if it is missing or empty). Merge that through a PR.
2. Tag the merged commit on `main` and push the tag: `git tag vX.Y.Z <commit-on-main> && git push origin vX.Y.Z`. A tag on a commit that is not on `main`, or whose name does not match `package.json`, stops in `verify`.

When a job fails:

| Failed job | What to do |
| --- | --- |
| `verify` (tag gate, CHANGELOG section, audit, lint, tests, build, tarball inventory) | Nothing was published. Fix it on `main` through a PR, bump to a new version and tag that. Do not move or reuse the old tag. |
| `rebuild` (checkout, Node setup or toolchain check, `npm ci`, build or pack failed) | Nothing was published and nothing was compared. Read the log: for a transient failure (network, registry, runner) use "Re-run failed jobs", which re-runs `rebuild` and then `publish`. For a real build error, fix it on `main` and release a new version. |
| `publish` stops at "require the rebuild to match" | Do not re-run: a re-run compares the same two results and fails again. The two builds of the same commit differ, so one of them did not come from the tagged source plus the lockfile. Download the `release-materials` artifact, pack the tag yourself from a clean clone (`npm ci --ignore-scripts && npm run build && npm pack --ignore-scripts`), compare `tar -tvzf` listings and the extracted files, fix the cause on `main` and release a new version. |
| `publish`, after npm accepted the tarball (for example the job failed or timed out after the PUT) | Use "Re-run failed jobs". The publish job asks npm for the exact version first: when npm already serves this tarball's sha512 integrity it skips `npm publish` with a notice, and `verify-public` and `release` continue. Any other npm answer fails the job. If npm accepted the upload but still answers 404 while the record propagates, the re-run tries `npm publish`, npm refuses the existing version and the job fails safely: wait a few minutes and re-run again. |
| `verify-public` (npm record or attestation not ready within 10 minutes) | Use "Re-run failed jobs". It does not publish anything. |
| `release` | Use "Re-run failed jobs". |

Never create the GitHub Release by hand: the `release` job creates it from the CHANGELOG section, and if one already exists it leaves it unchanged with a warning.

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright M Causevic.

Versions through 0.2.2 were published under AGPL-3.0-or-later; that grant can't be retracted, so anyone already depending on one of those versions under AGPL terms keeps that license for that version. Every version from 0.3.0 onward is Apache-2.0.
