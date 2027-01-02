# Changelog

## v0.5.0

**Who may have wrong records:** anyone who passed Vercel AI SDK results, or logs of them, to an earlier version together with a model name. The AI SDK uses the field names `inputTokens` and `outputTokens`, and so does AWS Bedrock. Earlier versions took the names as proof of Bedrock: they recorded the provider as `aws.bedrock` and dropped the cache and reasoning counts, with no error. Results passed without a model name were rejected, so those are not affected.

With SDK 5 the input count can also be too low, because that SDK leaves cached tokens out for Anthropic and Bedrock. For one Anthropic request with 10,500 input tokens, 0.4.2 gives 5,000.

**What to do:** find records whose `provider` is `aws.bedrock` and that came from the AI SDK, including calls that did go to Bedrock. Reprocess them from the AI SDK steps (SDK 6 and 7) or from the provider's own response (SDK 5).

New:

- **Vercel AI SDK 6 and 7.** `normalize(step)` reads a step, or a result with one step. `provider` is the provider package the SDK used, and `source` is `ai-sdk`. Checked with `ai` 6.0.356 and 7.1.23 and their OpenAI, Anthropic and Bedrock packages: the counts equal those from the provider's own response, including Anthropic compaction, where the SDK itself leaves out cache tokens.
- **DeepSeek cache hits.** `prompt_cache_hit_tokens` is now reported as `cacheReadTokens`. `inputTokens` is unchanged, because it already includes them.

Rejected now, because the answer would be a guess:

- `inputTokens` and `outputTokens` with no evidence of Bedrock, or with `cacheCreationInputTokens`, which Bedrock does not have. Full Bedrock Converse responses still work. Pass `provider: "bedrock"` if you store only the counts.
- AI SDK 5 usage, a result with several steps, and a step that does not name its provider. Each error says what to pass instead.
- An OpenAI-format response whose `total_tokens` is not input plus output. xAI, for example, can report reasoning tokens outside the output count; earlier versions left them out.

Types: `ProviderId` has a new member, `ai-sdk`, and `Adapter.detect` receives the options as an optional second argument.

## v0.4.2

**Who got wrong numbers:** anyone who normalized Anthropic responses with 0.3.0, 0.4.0 or 0.4.1 without passing `provider: "anthropic"`. Anthropic now sends a field named `output_tokens_details`, which those versions took as proof of an OpenAI response. They recorded the provider as `openai` and left the cache tokens out of `inputTokens`, with no error.

**What to do:** find records whose `provider` is `openai` and whose model is a Claude model, and reprocess them from the raw responses. The missing cache tokens cannot be recovered from the normalized records.

Example, from the same raw response (2,095 uncached, 2,051 cache read and 2,051 cache write tokens): 0.4.1 gave `openai` with 2,095 input tokens; 0.4.2 gives `anthropic` with 6,197.

Other counts that change. Reprocess these too if you use the features:

- **Anthropic compaction:** every earlier version left out the tokens billed for compaction. They are now added from `usage.iterations`.
- **OpenAI cache writes:** `cache_write_tokens` is now reported as `cacheWriteTokens`. Every earlier version dropped it. `inputTokens` is unchanged, because it already includes these tokens.
- **Anthropic thinking:** `thinking_tokens` is now reported as `reasoningTokens`. `outputTokens` is unchanged, because it already includes them.

Accepted now, rejected before:

- A `null` token count or model is treated as absent. 0.4.0 and 0.4.1 rejected Anthropic responses with null cache counts.
- The Anthropic `message_start` stream event, whose usage sits under `message`. Its output count is not the final one.

Rejected now, because the answer would be a guess:

- A response that fits more than one provider, or one whose only hint is an `output_tokens_details` without a known field in it. Pass `provider` to decide.
- An Anthropic response billed to two models (an advisor call or a server-side fallback). Earlier versions returned the top-level counts and left out the other model. The README shows how to normalize each entry.
- `usage.iterations` that is malformed, has an unknown entry type, or disagrees with the top-level counts.

Unchanged: a Gemini response without `candidatesTokenCount` is still rejected, because Google's docs do not say what a missing count means. The error now names the adapter.

Docs: removed a link to a repository that is not public.

## v0.4.1

- Fix: the installed `agent-normalize` command did nothing and exited 0 on Linux and macOS, because npm starts it through a link and the start check compared the link with the real file. Library use and `node dist/cli.js` were not affected. If a script or CI job relied on this command there, its earlier passes checked nothing. CI now runs the packed command through `node_modules/.bin`.

## v0.4.0

Reject malformed usage and unsafe totals, count Gemini thoughts and tool prompts, bound labels, and refuse forced output through symbolic links. Added lockfile integrity checks and pinned the npm CLI archive digest. Review rejected records before reprocessing usage.

- CI: every GitHub Action moves to its current major release, still pinned to a full commit SHA with a `# vX.Y.Z` comment (Dependabot's tag-based bumps were closed because they would have dropped the SHA pins). `actions/checkout` v6.1.0 (v4.4.0 in `codeql.yml`) -> v7.0.1 `3d3c42e5aac5ba805825da76410c181273ba90b1`; `actions/setup-node` v6.5.0 -> v7.2.0 `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`; `actions/upload-artifact` v4.6.2 -> v7.0.2 `cf430e030ddbb5b0abf93d22962f4752f3646cd9`; `actions/download-artifact` v4.3.0 -> v8.0.2 `9000827ccba6bdab643e8b6fd33ac0654aef8333`; `github/codeql-action` (`init`, `autobuild`, `analyze`) v3.39.6 -> v4.39.6 `819595899d1cfe1cc8699600736abce75d59edb3`, which clears the v3 deprecation warning. No input changes were needed: checkout v7 changes no fetch or ref behavior from v6.1.0 (ESM build, a fork-PR block for `pull_request_target` and `workflow_run`, which no workflow here uses), so `rebuild`'s HEAD equals `GITHUB_SHA` check is unaffected; setup-node v7 drops the dummy `NODE_AUTH_TOKEN` it used to export with `registry-url`, which npm trusted publishing (OIDC) does not use, and automatic npm caching stays off because `package.json` has no `packageManager` field; upload-artifact v7 and download-artifact v8 are the current matching pair (same `@actions/artifact` 6.3.1, released together), the artifact is still a zip uploaded and downloaded by name, and download v8 now fails on a digest mismatch by default instead of warning. `persist-credentials: false`, `NODE_VERSION` and every release guard are unchanged. The tag-only `publish.yml` jobs cannot run on a pull request, so the new pins there are checked by actionlint, not by a release run.
- Release: every `actions/setup-node` step in `publish.yml` now installs one exact Node version from the workflow-level `NODE_VERSION` (`22.24.0`, the newest 22.x on nodejs.org/dist/index.json on 2026-12-12) instead of the `"22"` range, which run 49027120229 resolved from the runner cache to 22.23.5. `verify` and `rebuild` print `node --version` and `npm --version` and fail if Node is not exactly `v${NODE_VERSION}`, so both builds are known to use the same toolchain.
- Release: `rebuild` passes its tarball file name and sha256 to `publish` as job outputs instead of an uploaded artifact (the `rebuild-sha256` artifact and its download are gone). `publish` reads them through `env`, never through template expansion in the script, requires the file name to be `agent-trace-normalizer-<version>.tgz` and the hash to be 64 lowercase hex characters, recomputes the sha256 of the verified tarball, and stops unless they are equal. This still runs before the OIDC-capable npm is installed.
- Release: `publish` asks npm for the exact version before publishing (port of the same step in `mcp-kinetic-gain`). HTTP 404 publishes. HTTP 200 whose `name`, `version` and `dist.integrity` equal the verified tarball's sha512 skips `npm publish` with a notice, so "Re-run failed jobs" after npm already accepted the tarball no longer fails on an immutable version. HTTP 200 with anything else, any other status, or a curl error fails the job. The npm install and publish steps run only when the check says publish. Simulated with a stubbed curl and the real `agent-trace-normalizer@0.3.0` tarball (404 publish, 200 match skip, 200 wrong integrity, wrong version or non-JSON body fail, 500, 429 and curl error fail), and run once against the live registry (0.3.0 skips, 9.9.9 publishes).
- Docs: README has a new "Releasing" section: rename `Unreleased` to `## vX.Y.Z` before tagging, push the tag from a commit on `main`, and what to do when each job fails.

- CI: every action in `.github/workflows/*.yml` (`actions/checkout`, `actions/setup-node`, `github/codeql-action`) is pinned to a full commit SHA with a trailing `# vX.Y.Z` comment, on the same major versions as before. Dependabot's `github-actions` ecosystem keeps proposing updates against the pinned SHAs.
- CI: every `actions/checkout` step sets `persist-credentials: false`. No workflow pushes, so the job token is no longer left in `.git/config` for later steps.
- Release: `publish.yml` now refuses to publish unless the pushed tag's commit is an ancestor of `origin/main` and the tag name without its leading `v` equals `package.json`'s `version`. Each failure prints a `::error::` line naming the mismatch. Checkout uses `fetch-depth: 0` and the step fetches `main` explicitly before the check.
- Release: `publish.yml` is split into four jobs so the npm OIDC token never exists in a job that runs dependency code. `verify` (`contents: read`) runs the tag gate, extracts this version's CHANGELOG section, runs `npm ci`, audit, lint, typecheck, coverage and build, packs the tarball once with `--ignore-scripts`, fails on any tarball path outside the `files` allowlist, writes sha256 files and uploads them as an artifact (30-day retention). `publish` (`contents: read`, `id-token: write`, environment `release`) does no checkout and no `npm ci`: it downloads the artifact, checks the sha256 and runs `npm publish <tgz> --provenance --access public --ignore-scripts`. `verify-public` (`contents: read`) polls npm with backoff for up to 10 minutes until the published record's sha512 integrity equals the verified tarball and a provenance attestation is present. `release` (`contents: write`, environment `release`) then creates the GitHub Release with `gh release create --verify-tag`, using the CHANGELOG section as notes, so the Release is no longer created by hand.
- Release: `verify-public` now checks what the provenance says, not only that it exists. After the integrity match it fetches `dist.attestations.url` (which must be npm's attestation URL for this package and version), requires exactly one SLSA v1 attestation, decodes the DSSE payload and requires: workflow repository `https://github.com/mizcausevic-dev/agent-trace-normalizer`, workflow path `.github/workflows/publish.yml`, workflow ref `refs/tags/<tag>`, a single resolved dependency for that repository and ref whose `gitCommit` equals the run's commit, and a single subject `pkg:npm/agent-trace-normalizer@<version>` whose sha512 equals the verified tarball. Each field prints `ok` or `FAIL`. It reads the statement npm stores and does not re-verify the Sigstore signature. Tested against the real `agent-trace-normalizer@0.3.0` attestation (tag `v0.3.0`, commit `bcb311a`) as the positive control, plus wrong ref, repository, path and commit, a one-byte-changed tarball, a duplicate SLSA attestation, an extra subject and a foreign attestation URL as negatives.
- Release: new `rebuild` job (`contents: read`, no environment, no `id-token`) runs in parallel with `verify` on its own runner. It checks out the tag commit fresh, runs `npm ci --ignore-scripts` (so a dependency install script that tampers in `verify` produces a mismatch), `npm run build` and `npm pack --ignore-scripts`, and uploads only the tarball's sha256. `publish` now needs both jobs and stops before the OIDC-capable npm is installed unless the rebuild sha256 line is byte-identical to the verified one. Reproducibility was checked first: two clean clones of `v0.3.0` each packed to sha256 `aa1738030b1862b0974201fd91a51d5e259befed887b0b8392506ff401b52df3`, the same bytes npm serves for 0.3.0, and two clean clones of `main` (675f1b4) each packed to `aebca3edfc9917da734be9a581ddb0fe17176c3df60162cd27c3e9e7e6f50bf1`. npm pack writes fixed mtimes, normalized modes and owners, and a stable entry order; the `tsc` output was identical across clones.
- Release: a tag now needs a non-empty `## vX.Y.Z` section in `CHANGELOG.md` (rename `Unreleased` before tagging). Without it the release stops in `verify`, before anything is published.
- Release: the publish job installs `npm@11.19.0` with `--ignore-scripts` (was 11.5.1; trusted publishing needs 11.5.1 or later).
- Dev dependencies: `vitest` and `@vitest/coverage-v8` move to `^4.1.12`, clearing GHSA-qxg6-89mg-rqv8 and GHSA-xp26-3454-mjgp in `@vitest/mocker` (fixed in 4.1.12). `npm audit fix` could not apply this on its own: `vitest` pins `@vitest/mocker` to an exact version, and `vitest` and `@vitest/coverage-v8` each declare the other as an exact-version peer, so neither could move alone. Both were bumped in one install. Dev-only; the published tarball has no runtime dependencies.

## v0.3.0 - 2026-12-12

**Breaking: `inputTokens` changes value for Anthropic and Bedrock responses that report cache tokens.**

The OpenTelemetry GenAI semantic conventions say the total input token count MAY be published regardless of whether the tokens were cached, that is, `inputTokens` is meant to be the full input count across every provider. This package already claims OTel GenAI alignment and its README documents `cacheReadTokens`/`cacheWriteTokens` as "already included in `inputTokens`". That was true for OpenAI, but not for Anthropic or Bedrock: both vendors document `input_tokens`/`inputTokens` as excluding cache tokens (`total_input_tokens = cache_read_input_tokens + cache_creation_input_tokens + input_tokens` per Anthropic's and AWS's own prompt-caching docs).

- Fix: Anthropic and Bedrock adapters now add `cache_read_input_tokens`/`cacheReadInputTokens` and `cache_creation_input_tokens`/`cacheWriteInputTokens` into `inputTokens`, matching the documented invariant and the OTel convention. `cacheReadTokens`/`cacheWriteTokens` are still broken out separately, unchanged.
- **Every version from 0.2.0 through 0.2.2 undercounted `inputTokens` for any Anthropic or Bedrock response that used prompt caching.** On a cache-heavy request this is not a rounding error, a response with a small fresh-token count and a large cache-read count reported an `inputTokens` far below the real total. If you built cost/billing logic on top of `inputTokens` from those versions, cached Anthropic/Bedrock input was undercounted; re-run affected calculations after upgrading.
- Worked example (from [examples/agent-inspect.md](examples/agent-inspect.md)): an Anthropic response with `input_tokens: 50`, `cache_read_input_tokens: 100000` and `cache_creation_input_tokens: 1500` normalized to `inputTokens: 50` before 0.3.0 and normalizes to `inputTokens: 101550` (`50 + 100000 + 1500`) on 0.3.0, from the same raw response.
- Gemini's `candidatesTokenCount`/`thoughtsTokenCount` relationship is not stated in Google's public docs and is left unchanged pending a live API check; do not assume it follows the same pattern as Anthropic/Bedrock.
- Added a golden-invariant test (`inputTokens >= cacheReadTokens + cacheWriteTokens`, `outputTokens >= reasoningTokens`) per provider so this class of bug fails a test, not just a doc mismatch.

**Breaking: a bare `{ input_tokens, output_tokens }` payload with no provider marker now throws instead of defaulting to Anthropic.**

Anthropic's Messages API and OpenAI's Responses/Agents usage report `input_tokens`/`output_tokens` under identical key names. v0.1.1 fixed detection for the case where OpenAI's `object: "response"` marker is present, but the fallback direction, no marker on either side, still defaulted to Anthropic (a catch-all `r.object !== "response"`). This silently mislabeled any marker-less OpenAI Responses/Agents usage object as Anthropic and dropped its cache and reasoning tokens with no error, the same failure class independently found in a different tool's normalizer during this review.

- Fix: `anthropic` detection now requires positive evidence (`type: "message"`/`"message_start"`, or a `cache_read_input_tokens`/`cache_creation_input_tokens` field). `openai` detection additionally treats `input_tokens_details`/`output_tokens_details` as a hard signal, those key names don't exist in Anthropic's API, so their presence alone identifies the shape even without the Responses API envelope (this is exactly what an OpenAI Agents SDK usage object looks like).
- **If you were relying on a bare `input_tokens`/`output_tokens` payload with no marker resolving to Anthropic, it now throws `no adapter recognized this response shape`.** Pass `{ provider: "anthropic" }` (or `--provider anthropic`) explicitly for that shape going forward.
- Hardening: adapter `detect()` guards use `Object.hasOwn` instead of the `in` operator, and the provider lookup table in `normalize()` uses a null-prototype object, closing a `__proto__`-as-provider-name path for an embedded library running inside another process's prototype chain.

**Breaking (CLI): `--out` no longer silently overwrites an existing file, and a write failure now exits 2 instead of 1.**

- **If a script runs `agent-normalize ... --out <file>` against a path that already exists, it now fails with a "file already exists" error instead of overwriting it.** Pass the new `--force` flag to keep the old overwrite behavior.
- **An unwritable `--out` path (bad directory, permissions) now exits with code 2, not 1.** Exit code 1 is reserved for "some records failed to normalize" (see `--help`); a total write failure was previously indistinguishable from that on exit code alone.
- A flag's value can no longer itself look like another flag (e.g. `--model --out foo.json` now errors instead of treating `--out` as the model id and silently normalizing the wrong file). A `--` terminator is available for a source path that itself starts with `-`.
- Malformed JSON input no longer echoes a fragment of the raw file content in its error message.
- A pretty-printed (multi-line) single JSON object is now accepted as input; previously only single-line objects, arrays, and JSONL were.

**Changed: license AGPL-3.0-or-later -> Apache-2.0.**

`agent-trace-normalizer` has 0 downloads and no external contributors; the license change needed no third-party consent. Copyright is held by M Causevic individually, no IP assignment to Kinetic Gain LLC exists.

- The normalizer is a ~200-line adapter layer with no moat to defend, its value is being easy to depend on. AGPL made that impossible in practice: a copyleft dependency in a server application is a blanket-ban for most engineering orgs regardless of how the analysis actually shakes out, since AGPL's network-interaction clause creates ambiguity most legal teams won't spend time resolving case by case.
- **Published versions 0.1.0 through 0.2.2 remain AGPL-3.0-or-later.** A license grant already made can't be retracted; anyone depending on one of those versions keeps that license for that version. Every version from 0.3.0 onward is Apache-2.0.
- `package.json`'s `files` array now includes `src` and `tsconfig.json` in addition to `dist`, closing an AGPL-era gap where the published tarball shipped compiled output with no corresponding source, moot under Apache-2.0 (no source-offer obligation), but source availability without hunting down a matching git tag is worth keeping regardless of license.
- `NOTICE` and the README's License section name M Causevic as the copyright holder (#28 corrected an unreleased draft of this change that named Kinetic Gain LLC).

**Other changes**

- CLI: input files larger than 256 MB are now rejected with an error before they are read (a capacity ceiling for the operator's own input, not a security boundary).
- CI: `npm run check:no-network` (`scripts/check-no-network.mjs`) fails the build if anything under `src/` imports a networking builtin, backing the "no network calls" statement in `SECURITY.md`.
- CI: `ci.yml` and `publish.yml` install with `npm ci` against the committed lockfile instead of `npm install`, the publish workflow pins the npm CLI to 11.5.1, and `npm audit --audit-level=high` runs immediately after install in both workflows.
- Dev dependencies: vitest and `@vitest/coverage-v8` bumped to 4.1.11 (GHSA-82fw-gwwq-j7x9), and an npm override pins `js-yaml` to `^4.3.2` (GHSA-2883-xcg3-v3hh). Release prep refreshed the lockfile with `npm audit fix` to clear the high and critical advisories `npm audit` reported against dev-only transitive dependencies (`brace-expansion`, `cross-spawn`, `source-map-js`, `vite`). No runtime dependencies were added; the package still has none.
- Docs: [examples/agent-inspect.md](examples/agent-inspect.md), a field-mapping recipe from `normalize()` output to AgentInspect's `PersistedTokenUsage` for all four providers.

## v0.2.2 — 2026-09-11

- CI fix: pin a current npm CLI (`npm install -g npm@latest`) in the publish workflow. Node 22's bundled npm predates OIDC trusted-publishing support; the v0.2.1 attempt signed provenance successfully but 404'd on the actual publish PUT.

## v0.2.1 — 2026-09-11 (never published)

- No functional change. Attempted first release via the npm Trusted Publisher (GitHub Actions OIDC) — failed at the publish step; see v0.2.2.

## v0.2.0 — 2026-09-11

- Add `cacheReadTokens` / `cacheWriteTokens` / `reasoningTokens` to `NormalizedUsage`, populated from OpenAI (`prompt_tokens_details`/`completion_tokens_details`, `input_tokens_details`/`output_tokens_details`), Anthropic (`cache_read_input_tokens`/`cache_creation_input_tokens`), Bedrock (`cacheReadInputTokens`/`cacheWriteInputTokens`), and Gemini (`cachedContentTokenCount`/`thoughtsTokenCount`), when the provider reports them. Already included in `inputTokens`/`outputTokens`; broken out because they bill at different rates.
- Remove `"generic"` from `ProviderId` and the CLI's `--provider` values — it was accepted but silently treated as "auto-detect," not a real adapter. Forcing an unsupported value now errors instead of behaving unpredictably.
- Fix: `package.json` `repository.url` normalized to the canonical `git+https://...git` form (npm was silently auto-correcting it on every publish); added `homepage` and `bugs` fields.

## v0.1.1 — 2026-09-11

- Fix: OpenAI Responses API payloads (`usage.input_tokens`/`output_tokens`, `object: "response"`) were misdetected as Anthropic, since Anthropic's Messages API uses the same usage field names. The openai adapter now recognizes both shapes; the anthropic adapter checks for the OpenAI Responses marker before claiming a match.
- Test: regression coverage for both the Responses API shape and a genuine Anthropic response carrying `type: "message"`.

## v0.1.0 — 2026-05-25

- Initial release: normalize raw LLM provider responses into a canonical usage record.
- Adapters for OpenAI, Anthropic, AWS Bedrock, and Google Gemini, with shape auto-detection (specific shapes tried before generic) and a forced-`--provider` override.
- Canonical output aligns to the OTel GenAI `provider.name` convention and composes directly with `llm-cost-span-exporter`.
- Library API (`normalize`, `normalizeMany`) + CLI (`agent-normalize`) accepting JSON array / object / JSONL, with per-record error collection.
- Node 20/22 CI (lint, typecheck, coverage, build, demo, `npm audit`), AGPL-3.0-or-later, Dependabot.
