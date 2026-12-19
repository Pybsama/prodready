<div align="center">

# ProdReady

**Audit any repository for production readiness. One score, twelve rules and a concrete fix for every finding.**

[![CI](https://github.com/hearty22/prodready/actions/workflows/ci.yml/badge.svg)](https://github.com/hearty22/prodready/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@hearty22/prodready)](https://www.npmjs.com/package/@hearty22/prodready)
[![npm downloads](https://img.shields.io/npm/dm/@hearty22/prodready)](https://www.npmjs.com/package/@hearty22/prodready)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-5fa04e)](package.json)

[npm](https://www.npmjs.com/package/@hearty22/prodready) · [Case study](https://escalantefacundo-portfolio.vercel.app/en/proyectos/prodready) · [GitHub Action](#github-action)

<img src="docs/demo.gif" alt="ProdReady CLI auditing a repository and showing a weighted production-readiness score with fixes" width="760" />

</div>

## Why ProdReady?

Production readiness lives in a dozen places: CI config, tests, lockfiles, Dockerfiles, a security policy, dependency updates. Small teams check a few of those and forget the rest.

ProdReady performs a **static audit** of a repository, structurally inspecting configs and files (without executing untrusted code) and returning **one score with a list of fixes**. It runs locally and in CI. No server, no account, no telemetry.

- **12 deterministic rules** across build, tests, docs, operations and security.
- **Structural checks & scan integrity**: parses CI YAML and Docker stages instead of naive grep, and downgrades rules if unreadable paths make a scan incomplete.
- **Actionable findings**: every failure explains the problem and the fix.
- **Three output formats**: terminal, Markdown and JSON.
- **GitHub Action**: posts or updates a PR comment, exposes `score` and `report-path` outputs, and fails below `--fail-under`.
- **Zero config (with optional `.prodready.yml`)**: works out of the box on polyglot repos, workspaces and major CI providers (GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Bitbucket Pipelines).

## Quick start

```bash
# In a project
pnpm add -D @hearty22/prodready
pnpm exec prodready .

# Or without installing
pnpm dlx @hearty22/prodready .
```

Requires Node.js 22 or newer.

## CLI usage

```bash
prodready [path] [options]
```

| Option                                    | Description                                                        |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `-f, --format <terminal\|markdown\|json>` | Output format. Defaults to `terminal`.                             |
| `-c, --config <path>`                     | Path to config file. Auto-discovers `.prodready.yml` when omitted. |
| `--fail-under <score>`                    | Exit with code 1 when the score is below the threshold.            |
| `-h, --help`                              | Show usage.                                                        |
| `-v, --version`                           | Show the version.                                                  |

```bash
prodready .
prodready ./service --format json
prodready . --format markdown
prodready . --config .prodready.yml --fail-under 80
```

## Configuration (`.prodready.yml`)

ProdReady needs no config by default, and automatically loads `.prodready.yml` (or `.prodready.yaml`) from the audited root when present:

```yaml
failUnder: 80
ignore:
  - "fixtures/**"
  - "docs/examples/**"
rules:
  docs/license: off
  security/policy:
    enabled: false
  tests/present:
    weight: 20
```

Disabled rules appear in the report as `skip` (`Rule disabled by configuration.`) so exclusions stay visible in pull request reviews while their weight is excluded from the score. The CLI flag `--fail-under` overrides `failUnder` from the config, and invalid configs (unknown options or rule IDs) exit with code 2.

### Sample output

```text
ProdReady v0.1.0
/home/facundo/projects/example-service

✓ Build       20/20  (100%)
✓ Tests       16/16  (100%)
✗ Security    22/42  (52%)
- Operate      n/a    (no rules)
✓ Docs        12/12  (100%)

✓ Build
    Dependency lockfile
    CI workflow
    Automated tests
    No obvious secrets
    No committed env files
- Operate
    Docker build context
    Dockerfile hardening
✗ Security
    Dependency audit in CI
        No active dependency audit step found in CI.
        fix: Run pnpm audit, npm audit, pip-audit, cargo audit, govulncheck, or dependency-review-action in CI.
    Security policy
        No SECURITY.md found.
        fix: Add a security policy with a private reporting channel.
    Dependency updates
        No automated dependency update config found.
        fix: Add Dependabot or Renovate to keep dependencies current.

Score: 78/100
7 passed, 0 warnings, 3 failed, 2 skipped
```

## GitHub Action

```yaml
name: ProdReady

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - id: prodready
        uses: hearty22/prodready@v0
        with:
          fail-under: 80
```

| Input / Output | Kind   | Description                                                     |
| -------------- | ------ | --------------------------------------------------------------- |
| `path`         | input  | Path to the repository to audit (default `.`).                  |
| `config`       | input  | Optional path to `.prodready.yml`.                              |
| `fail-under`   | input  | Fail the step when the score is below this threshold.           |
| `comment`      | input  | Post or update a PR comment with the report (default `"true"`). |
| `score`        | output | Computed production-readiness score (`0`–`100`).                |
| `report-path`  | output | Path to the generated Markdown report file.                     |

The Action runs the standalone `dist/cli.js` bundle on Node 22, posts or updates a PR comment (gracefully downgrading to a warning on fork PRs without `pull-requests: write`), and exits non-zero when the score is below `fail-under`.

## Rules

| Rule                        | Category | Weight | Checks                                                                                                                                                 |
| --------------------------- | -------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/readme`               | Docs     |      8 | `README.md` exists and has content and a heading.                                                                                                      |
| `docs/license`              | Docs     |      4 | A non-empty license file exists.                                                                                                                       |
| `build/lockfile`            | Build    |      8 | Dependency lockfiles are committed; allows polyglot repos while warning on duplicate same-ecosystem locks.                                             |
| `build/ci`                  | Build    |     12 | A CI config exists (GitHub, GitLab, CircleCI, Azure, Bitbucket) and has an active test step.                                                           |
| `build/dockerignore`        | Build    |      4 | A `.dockerignore` covers every discovered Dockerfile.                                                                                                  |
| `tests/present`             | Tests    |     16 | Test cases, annotations or `[tool.pytest.ini_options]` in the root `pyproject.toml`. Checks npm test scripts when applicable.                          |
| `operate/dockerfile`        | Operate  |      8 | Multi-stage builds use a non-root `USER` and an active `HEALTHCHECK` for exposed ports, including inherited settings.                                  |
| `security/secrets`          | Security |     12 | No obvious hardcoded secrets; warns when unreadable files make the scan incomplete.                                                                    |
| `security/dependency-audit` | Security |      8 | CI runs an enforced dependency audit command or official audit action.                                                                                 |
| `security/policy`           | Security |      6 | `SECURITY.md` exists with content.                                                                                                                     |
| `security/env-files`        | Security |     10 | No committed `.env*` files (allowing `.env.example`/`.sample`); warns on unreadable directories.                                                       |
| `security/updates`          | Security |      6 | Dependabot or Renovate is configured.                                                                                                                  |

## Scoring

Each rule returns `pass` (full weight), `warn` (half weight), `fail` (zero) or `skip` (excluded). The final score is the weighted average across evaluated rules, rounded to an integer. Because ProdReady performs static analysis rather than executing project builds or test suites, rules verify configuration structure and degrade to `warn` whenever ignored errors (`continue-on-error`, `|| true`) or unreadable paths reduce assurance.

## Architecture

```text
src/
├── cli.ts              # argument parsing, target/config validation, exit codes
├── core/
│   ├── config.ts       # .prodready.yml loader and schema validation
│   ├── fs.ts           # single-pass repo inventory, ignore globs, FS error tracking
│   ├── report.ts       # terminal, Markdown and JSON reports
│   ├── scanner.ts      # runs rules with shared context and config overrides
│   ├── score.ts        # weighted scoring
│   └── types.ts        # rule, config and report contracts
└── rules/
    ├── build/          # lockfile, CI, dockerignore
    ├── docs/           # README, license
    ├── operate/        # Dockerfile
    ├── security/       # secrets, audit, policy, env files, updates
    ├── shared/         # structural CI YAML parser and Dockerfile discovery
    └── tests/          # test files and package.json script checks
```

A rule is an object with `id`, `title`, `category`, `weight` and `run(context)`. `run` returns a status and a list of findings. Adding a rule means dropping a file in `src/rules` and registering it in `src/rules/index.ts`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full workflow.

## Development

```bash
pnpm install
pnpm dev .
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node dist/cli.js .
```

The CLI is bundled into a zero-dependency standalone ESM file with tsup and tested with Vitest. `dist/cli.js` is committed because the GitHub Action runs that bundle directly; CI enforces `git diff --exit-code -- dist/cli.js` so `pnpm build` cannot be forgotten.

## Roadmap

- Badge endpoint with the latest score.
- Deeper Python support (`pyproject.toml`, pytest, pip-audit).
- Optional checks for health endpoints, backups and SBOMs.

## License

MIT
