import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ciRule } from "../src/rules/build/ci";
import { dockerignoreRule } from "../src/rules/build/dockerignore";
import { lockfileRule } from "../src/rules/build/lockfile";
import { licenseRule } from "../src/rules/docs/license";
import { readmeRule } from "../src/rules/docs/readme";
import { dockerfileRule } from "../src/rules/operate/dockerfile";
import { dependencyAuditRule } from "../src/rules/security/dependency-audit";
import { envFilesRule } from "../src/rules/security/env-files";
import { securityPolicyRule } from "../src/rules/security/policy";
import { secretsRule } from "../src/rules/security/secrets";
import { updatesRule } from "../src/rules/security/updates";
import { testsRule } from "../src/rules/tests/tests";
import type { ScanFs } from "../src/core/types";

const directories: string[] = [];

async function makeRepo(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "prodready-"));
  directories.push(root);

  for (const [file, content] of Object.entries(files)) {
    const fullPath = join(root, file);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }

  return root;
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await chmod(directory, 0o755).catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("readmeRule", () => {
  it("passes with a heading and enough content", async () => {
    const root = await makeRepo({ "README.md": `# Demo\n\n${"x".repeat(300)}\n` });
    await expect(readmeRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails without a README", async () => {
    const root = await makeRepo({});
    await expect(readmeRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("licenseRule", () => {
  it("passes when a license file exists", async () => {
    const root = await makeRepo({ LICENSE: "MIT" });
    await expect(licenseRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails without a license", async () => {
    const root = await makeRepo({});
    await expect(licenseRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("lockfileRule", () => {
  it("passes with one lockfile", async () => {
    const root = await makeRepo({ "pnpm-lock.yaml": "lockfileVersion: '9.0'" });
    await expect(lockfileRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("warns with multiple lockfiles in the same ecosystem", async () => {
    const root = await makeRepo({ "pnpm-lock.yaml": "", "package-lock.json": "{}" });
    await expect(lockfileRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("passes on polyglot repositories with lockfiles from different ecosystems", async () => {
    const root = await makeRepo({ "pnpm-lock.yaml": "", "Cargo.lock": "", "go.sum": "" });
    await expect(lockfileRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("passes on multi-service repositories with nested lockfiles", async () => {
    const root = await makeRepo({
      "frontend/pnpm-lock.yaml": "",
      "backend/uv.lock": "",
    });
    await expect(lockfileRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("warns when a Node workspace contains stray nested Node lockfiles", async () => {
    const root = await makeRepo({
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "pnpm-lock.yaml": "",
      "packages/web/package-lock.json": "{}",
    });
    await expect(lockfileRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });
});

describe("ciRule", () => {
  it("passes when the workflow runs tests", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: pnpm test\n",
    });
    await expect(ciRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("warns when the workflow has no test step", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "jobs:\n  build:\n    steps:\n      - run: pnpm build\n",
    });
    await expect(ciRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("does not false-pass on YAML comments, shell comments, or disabled jobs", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": [
        "name: test pipeline",
        "# pnpm test",
        "jobs:",
        "  disabled:",
        "    if: false",
        "    steps:",
        "      - run: pnpm test",
        "  build:",
        "    steps:",
        "      - run: |",
        "          # vitest run",
        "          pnpm build",
      ].join("\n"),
    });
    await expect(ciRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("warns when test failures are ignored via continue-on-error or || true", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: pnpm test || true\n",
    });
    await expect(ciRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("supports GitLab CI, CircleCI, Azure Pipelines, and Bitbucket Pipelines", async () => {
    const gitlab = await makeRepo({
      ".gitlab-ci.yml": ".template:\n  script: pytest\ntest_job:\n  script:\n    - pytest\n",
    });
    await expect(ciRule.run({ root: gitlab })).resolves.toMatchObject({ status: "pass" });

    const circle = await makeRepo({
      ".circleci/config.yml":
        "version: 2.1\njobs:\n  test:\n    steps:\n      - checkout\n      - run:\n          command: cargo test\n",
    });
    await expect(ciRule.run({ root: circle })).resolves.toMatchObject({ status: "pass" });

    const azure = await makeRepo({
      "azure-pipelines.yml": "steps:\n  - script: go test ./...\n",
    });
    await expect(ciRule.run({ root: azure })).resolves.toMatchObject({ status: "pass" });

    const bitbucket = await makeRepo({
      "bitbucket-pipelines.yml":
        "pipelines:\n  default:\n    - step:\n        script:\n          - pnpm test\n",
    });
    await expect(ciRule.run({ root: bitbucket })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails on broken YAML syntax in CI workflow", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "jobs:\n  test: [\n",
    });
    await expect(ciRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("testsRule", () => {
  it("passes when test files contain real test cases", async () => {
    const root = await makeRepo({
      "src/example.test.ts":
        "import { it, expect } from 'vitest';\nit('works', () => expect(1).toBe(1));\n",
    });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails when test files are empty or only contain comments", async () => {
    const root = await makeRepo({
      "src/example.test.ts": "// TODO: write tests later\n",
    });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("warns when package.json uses npm's placeholder test script", async () => {
    const root = await makeRepo({
      "package.json": JSON.stringify({
        name: "demo",
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
      "src/example.test.ts": "test('works', () => expect(true).toBe(true));\n",
    });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("detects inline Rust tests and Go *_test.go files", async () => {
    const rust = await makeRepo({
      "src/lib.rs": "#[cfg(test)]\nmod tests {\n  #[test]\n  fn works() {}\n}\n",
    });
    await expect(testsRule.run({ root: rust })).resolves.toMatchObject({ status: "pass" });

    const go = await makeRepo({
      "pkg/math_test.go": 'package math\nimport "testing"\nfunc TestAdd(t *testing.T) {}\n',
    });
    await expect(testsRule.run({ root: go })).resolves.toMatchObject({ status: "pass" });
  });

  it("detects pytest functions", async () => {
    const root = await makeRepo({ "src/example.py": "def test_works():\n    assert True\n" });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("recognizes pytest configuration in the root pyproject.toml", async () => {
    const root = await makeRepo({
      "app.py": "print('hello')\n",
      "pyproject.toml": '[project]\nname = "demo"\n[tool.pytest.ini_options]\ntestpaths = ["qa"]\n',
    });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it.each([
    '[project]\nname = "demo"\n',
    "# [tool.pytest.ini_options]\n",
    'description = """\n[tool.pytest.ini_options]\n"""\n',
    "[tool.pytest.ini_options]\naddopts = [",
    "tool.pytest.ini_options = false\n",
  ])("ignores pyproject.toml without a valid pytest table (%s)", async (content) => {
    const root = await makeRepo({ "pyproject.toml": content });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("ignores pytest configuration in a nested project", async () => {
    const root = await makeRepo({ "example/pyproject.toml": "[tool.pytest.ini_options]\n" });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("only accepts pyproject.toml as a test runner when pytest is configured", async () => {
    const files = { "package.json": "{}", "test_demo.py": "def test_demo(): pass\n" };
    const metadata = await makeRepo({ ...files, "pyproject.toml": '[project]\nname = "demo"\n' });
    const pytest = await makeRepo({ ...files, "pyproject.toml": "[tool.pytest.ini_options]\n" });
    await expect(testsRule.run({ root: metadata })).resolves.toMatchObject({ status: "warn" });
    await expect(testsRule.run({ root: pytest })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails without test files", async () => {
    const root = await makeRepo({ "src/index.ts": "export const value = 1;\n" });
    await expect(testsRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("dockerfileRule", () => {
  it("passes with a multi-stage build and a non-root user in the final stage", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "RUN pnpm build",
        "FROM node:22",
        "COPY --from=build /app/dist ./dist",
        "USER node",
        'CMD ["node", "dist/cli.js"]',
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails if non-root USER is only set in an earlier build stage", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "USER node",
        "RUN pnpm build",
        "FROM node:22",
        "COPY --from=build /app/dist ./dist",
        'CMD ["node", "dist/cli.js"]',
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("fails if final stage sets USER 0 or reverts to USER root", async () => {
    const rootUid0 = await makeRepo({
      Dockerfile: "FROM node:22 AS build\nFROM node:22\nUSER 0:0\n",
    });
    await expect(dockerfileRule.run({ root: rootUid0 })).resolves.toMatchObject({ status: "fail" });

    const reverted = await makeRepo({
      Dockerfile: "FROM node:22 AS build\nFROM node:22\nUSER node\nUSER root\n",
    });
    await expect(dockerfileRule.run({ root: reverted })).resolves.toMatchObject({ status: "fail" });
  });

  it("passes when final stage inherits non-root USER from an earlier stage alias", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS base",
        "USER node",
        "FROM base",
        'CMD ["node", "dist/cli.js"]',
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails when the image runs as root in a single stage", async () => {
    const root = await makeRepo({
      Dockerfile: 'FROM node:22\nCMD ["node", "index.js"]\n',
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("warns when the final stage exposes a port without a HEALTHCHECK", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "FROM node:22",
        "USER node",
        "EXPOSE 3000",
        'CMD ["node", "server.js"]',
      ].join("\n"),
    });
    const result = await dockerfileRule.run({ root });
    expect(result.status).toBe("warn");
    expect(result.findings).toEqual([
      expect.objectContaining({
        severity: "warning",
        path: "Dockerfile",
        message: expect.stringMatching(/HEALTHCHECK/),
      }),
    ]);
  });

  it("passes when an exposed port has a HEALTHCHECK", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "FROM node:22",
        "USER node",
        "EXPOSE 3000",
        "HEALTHCHECK --interval=30s CMD wget -qO- http://localhost:3000/health || exit 1",
        'CMD ["node", "server.js"]',
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toEqual({
      status: "pass",
      findings: [],
    });
  });

  it("warns when HEALTHCHECK NONE disables an earlier check in the final stage", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "FROM node:22",
        "USER node",
        "EXPOSE 3000",
        "HEALTHCHECK CMD node check.js",
        "healthcheck   none",
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({
      status: "warn",
      findings: [expect.objectContaining({ message: expect.stringMatching(/HEALTHCHECK/) })],
    });
  });

  it("warns when a stage disables its inherited check but keeps the exposed port", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS base",
        "USER node",
        "EXPOSE 3000",
        "HEALTHCHECK CMD node check.js",
        "FROM base AS runtime",
        "HEALTHCHECK NONE",
        "FROM runtime",
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({
      status: "warn",
      findings: [expect.objectContaining({ message: expect.stringMatching(/HEALTHCHECK/) })],
    });
  });

  it("inherits the base check even if a sibling stage disables it", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS base",
        "USER node",
        "HEALTHCHECK CMD node check.js",
        "FROM base AS build",
        "HEALTHCHECK NONE",
        "FROM base",
        "EXPOSE 3000",
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toEqual({ status: "pass", findings: [] });
  });

  it("ignores EXPOSE in an earlier build stage when the final stage has no EXPOSE", async () => {
    const root = await makeRepo({
      Dockerfile: [
        "FROM node:22 AS build",
        "EXPOSE 9229",
        "FROM node:22",
        "USER node",
        'CMD ["node", "server.js"]',
      ].join("\n"),
    });
    await expect(dockerfileRule.run({ root })).resolves.toEqual({
      status: "pass",
      findings: [],
    });
  });

  it("skips when there is no Dockerfile", async () => {
    const root = await makeRepo({});
    await expect(dockerfileRule.run({ root })).resolves.toMatchObject({ status: "skip" });
  });
});

describe("securityPolicyRule", () => {
  it("passes when SECURITY.md exists", async () => {
    const root = await makeRepo({ "SECURITY.md": "Report vulnerabilities privately." });
    await expect(securityPolicyRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails without a security policy", async () => {
    const root = await makeRepo({});
    await expect(securityPolicyRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("envFilesRule", () => {
  it("passes with no env files", async () => {
    const root = await makeRepo({ ".env.example": "PORT=3000" });
    await expect(envFilesRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails when a .env file is committed", async () => {
    const root = await makeRepo({ ".env": "SECRET=value" });
    await expect(envFilesRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("fails when a nested .env.production.local file is committed", async () => {
    const root = await makeRepo({ "backend/.env.production.local": "SECRET=value" });
    await expect(envFilesRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("warns instead of passing when a directory could not be read", async () => {
    const fakeFs: ScanFs = {
      root: "/tmp/incomplete",
      files: [],
      fsErrors: [{ path: "restricted", operation: "readdir", code: "EACCES", message: "denied" }],
      readText: async () => undefined,
      pathExists: async () => false,
    };
    await expect(envFilesRule.run({ root: "/tmp/incomplete", fs: fakeFs })).resolves.toMatchObject({
      status: "warn",
    });
  });
});

describe("updatesRule", () => {
  it("passes with Dependabot", async () => {
    const root = await makeRepo({ ".github/dependabot.yml": "version: 2" });
    await expect(updatesRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails without an update config", async () => {
    const root = await makeRepo({});
    await expect(updatesRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});

describe("dockerignoreRule", () => {
  it("passes with a Dockerfile and .dockerignore", async () => {
    const root = await makeRepo({ Dockerfile: "FROM node:22", ".dockerignore": "node_modules" });
    await expect(dockerignoreRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("passes for nested service Dockerfile with service-local .dockerignore", async () => {
    const root = await makeRepo({
      "services/api/Dockerfile": "FROM node:22",
      "services/api/.dockerignore": "node_modules",
    });
    await expect(dockerignoreRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("fails with a nested Dockerfile and no .dockerignore", async () => {
    const root = await makeRepo({ "services/api/Dockerfile": "FROM node:22" });
    await expect(dockerignoreRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("skips when there is no Dockerfile", async () => {
    const root = await makeRepo({});
    await expect(dockerignoreRule.run({ root })).resolves.toMatchObject({ status: "skip" });
  });
});

describe("secretsRule", () => {
  it("detects an AWS access key", async () => {
    const fakeKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const root = await makeRepo({ "src/config.ts": `const key = "${fakeKey}";` });
    await expect(secretsRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("passes when no secret pattern matches and scan is complete", async () => {
    const root = await makeRepo({ "src/config.ts": "export const name = 'demo';" });
    await expect(secretsRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("warns instead of passing when unreadable files make the scan incomplete", async () => {
    const fakeFs: ScanFs = {
      root: "/tmp/incomplete",
      files: ["src/secret.ts"],
      fsErrors: [
        { path: "src/secret.ts", operation: "readFile", code: "EACCES", message: "denied" },
      ],
      readText: async () => undefined,
      pathExists: async () => true,
    };
    await expect(secretsRule.run({ root: "/tmp/incomplete", fs: fakeFs })).resolves.toMatchObject({
      status: "warn",
    });
  });
});

describe("dependencyAuditRule", () => {
  it("passes when CI runs an audit command", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "steps:\n  - run: pnpm audit --audit-level high\n",
    });
    await expect(dependencyAuditRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("passes when CI uses an official audit action", async () => {
    const root = await makeRepo({
      ".github/workflows/security.yml":
        "jobs:\n  review:\n    steps:\n      - uses: actions/dependency-review-action@v4\n",
    });
    await expect(dependencyAuditRule.run({ root })).resolves.toMatchObject({ status: "pass" });
  });

  it("does not false-pass on commented-out audit commands", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml":
        "jobs:\n  build:\n    steps:\n      - run: |\n          # pnpm audit\n          pnpm test\n",
    });
    await expect(dependencyAuditRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });

  it("warns when audit errors are ignored", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml":
        "jobs:\n  audit:\n    steps:\n      - run: pnpm audit\n        continue-on-error: true\n",
    });
    await expect(dependencyAuditRule.run({ root })).resolves.toMatchObject({ status: "warn" });
  });

  it("fails when CI does not run an audit", async () => {
    const root = await makeRepo({
      ".github/workflows/ci.yml": "steps:\n  - run: pnpm test\n",
    });
    await expect(dependencyAuditRule.run({ root })).resolves.toMatchObject({ status: "fail" });
  });
});
