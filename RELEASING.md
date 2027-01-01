# Releasing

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
