# Contributing to troynt/paperless-ngx

Open a pull request against **`main`**. Small fixes and focused performance
improvements don't need a prior issue or discussion. `dev` mirrors upstream.

## What to include

- **What changed and why?** Describe the problem and the fix. Flag any breaking changes.
- **How did you check it?** Share test results or manual checks and note anything
  you couldn't verify. For performance fixes, include before-and-after timings
  or query counts if available.

## Local checks

This fork requires Python 3.14. See the [development guide](docs/development.md)
for setup and benchmarks. Run the checks relevant to your change:

- **Back end** (`src/`): `uv run pytest` with an optional test path.
- **Front end** (`src-ui/`): `pnpm test` and `pnpm lint`.
- **Formatting and linting** (repository root): `uv run prek run --files <changed-files>`.

## Use of AI Tools

### This fork

AI-generated contributions and agent-opened PRs are welcome. In each PR, issue
or comment, disclose what AI wrote or changed, including code, tests, docs and
the PR description itself. Agents must also follow [AGENTS.md](AGENTS.md#contribution-boundaries).

Before merging, a human must review the changes, verify the results and take
responsibility for the contribution.

### Upstream Paperless-ngx

Contributing to the official project instead? Follow its
[contribution guidelines](https://github.com/paperless-ngx/paperless-ngx/blob/dev/CONTRIBUTING.md)
and [AI policy](https://github.com/paperless-ngx/paperless-ngx/blob/dev/CONTRIBUTING.md#use-of-ai-tools).
