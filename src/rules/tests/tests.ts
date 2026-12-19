import { basename } from "node:path";

import { parse as parseToml, type TomlTable } from "smol-toml";

import { getScanFs } from "../../core/fs";
import type { Rule, ScanFs } from "../../core/types";

const SOURCE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cs",
  ".cts",
  ".go",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".mjs",
  ".mts",
  ".php",
  ".py",
  ".rb",
  ".rs",
  ".swift",
  ".ts",
  ".tsx",
]);

const TEST_MARKERS = [
  /#\[cfg\(test\)\]/,
  /#\[(?:[\w:]+::)?test\b/,
  /\bdef\s+test_[A-Za-z0-9_]+/,
  /\bfunc\s+(?:Test|Example|Fuzz)[A-Z0-9_]/,
  /\b(?:describe|it|test)\s*\(/,
  /\b(?:expect|assert|assertEquals|assertEqual|assert_eq!)\b/,
  /@Test\b/,
  /\[(?:Fact|Theory|Test|TestMethod)\]/,
  /\bTEST(?:_F|_P)?\s*\(/,
];

function hasSourceExtension(file: string): boolean {
  const dotIndex = file.lastIndexOf(".");
  if (dotIndex === -1) return false;
  return SOURCE_EXTENSIONS.has(file.slice(dotIndex).toLowerCase());
}

function isTestFilePath(file: string): boolean {
  if (!hasSourceExtension(file)) return false;
  if (/(^|\/)(tests?|__tests__|specs?)\//.test(file)) return true;
  if (/\.(test|spec)\.[^./]+$/i.test(file)) return true;

  const name = basename(file);
  if (/^test_.+\.py$/i.test(name) || /_test\.(?:py|go|rs|rb)$/i.test(name)) return true;
  if (/_spec\.rb$/i.test(name)) return true;
  if (/Tests?\.(?:java|kt|cs)$/.test(name)) return true;

  return false;
}

function hasExecutableTestContent(content: string): boolean {
  const withoutComments = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("//") &&
        !(line.startsWith("#") && !line.startsWith("#[") && !line.startsWith("#![")),
    )
    .join("\n");

  if (withoutComments.length === 0) return false;
  return TEST_MARKERS.some((marker) => marker.test(withoutComments));
}

function isTomlTable(value: unknown): value is TomlTable {
  return Object.prototype.toString.call(value) === "[object Object]";
}

async function hasPytestConfig(fs: ScanFs): Promise<boolean> {
  if (!fs.files.includes("pyproject.toml")) return false;
  const content = await fs.readText("pyproject.toml");
  if (!content) return false;

  try {
    const { tool } = parseToml(content);
    return isTomlTable(tool) && isTomlTable(tool.pytest) && isTomlTable(tool.pytest.ini_options);
  } catch {
    return false;
  }
}

export const testsRule: Rule = {
  id: "tests/present",
  title: "Automated tests",
  category: "tests",
  weight: 16,
  async run(context) {
    const fs = await getScanFs(context);
    const candidateTestFiles = fs.files.filter(isTestFilePath);

    let verifiedTests = false;
    for (const file of candidateTestFiles) {
      const content = await fs.readText(file);
      if (content && hasExecutableTestContent(content)) {
        verifiedTests = true;
        break;
      }
    }

    const pytestConfigured = await hasPytestConfig(fs);
    if (!verifiedTests && !pytestConfigured) {
      const sourceFiles = fs.files.filter(
        (file) => hasSourceExtension(file) && !candidateTestFiles.includes(file),
      );
      for (const file of sourceFiles) {
        const content = await fs.readText(file);
        if (content && hasExecutableTestContent(content)) {
          verifiedTests = true;
          break;
        }
      }
    }

    if (!verifiedTests && !pytestConfigured) {
      if (candidateTestFiles.length > 0) {
        return {
          status: "fail",
          findings: [
            {
              severity: "error",
              message: "Test files exist, but none contain runnable test cases or assertions.",
              path: candidateTestFiles[0],
              fix: "Add real test cases and assertions to your test suite.",
            },
          ],
        };
      }

      return {
        status: "fail",
        findings: [
          {
            severity: "error",
            message: "No test files or test annotations found.",
            fix: "Add unit or integration tests and a test script.",
          },
        ],
      };
    }

    const scriptWarning = await checkPackageJsonTestScript(fs, pytestConfigured);
    if (scriptWarning) {
      return {
        status: "warn",
        findings: [
          {
            severity: "warning",
            message: scriptWarning,
            path: "package.json",
            fix: 'Configure a working "test" script in package.json.',
          },
        ],
      };
    }

    return { status: "pass", findings: [] };
  },
};

async function checkPackageJsonTestScript(
  fs: ScanFs,
  pytestConfigured: boolean,
): Promise<string | undefined> {
  const rootPkgText = await fs.readText("package.json");
  if (!rootPkgText) return undefined;

  let pkg: { scripts?: Record<string, unknown> };
  try {
    pkg = JSON.parse(rootPkgText) as { scripts?: Record<string, unknown> };
  } catch {
    return 'package.json is invalid JSON; cannot verify "test" script.';
  }

  const scripts = pkg.scripts ?? {};
  const testScript = typeof scripts.test === "string" ? scripts.test.trim() : undefined;

  if (testScript && /no test specified/i.test(testScript)) {
    return 'Tests exist, but package.json still uses npm\'s placeholder "test" script.';
  }

  const hasAnyTestScript =
    Boolean(testScript) ||
    Object.entries(scripts).some(
      ([name, cmd]) => name.startsWith("test:") && typeof cmd === "string" && cmd.trim().length > 0,
    );

  if (hasAnyTestScript || pytestConfigured) return undefined;

  const hasNonNodeTestRunner = await Promise.all([
    fs.pathExists("Cargo.toml"),
    fs.pathExists("go.mod"),
    fs.pathExists("pytest.ini"),
    fs.pathExists("Makefile"),
  ]).then((flags) => flags.some(Boolean));

  if (hasNonNodeTestRunner) return undefined;

  const nestedPkgFiles = fs.files.filter(
    (file) => file !== "package.json" && file.endsWith("/package.json"),
  );
  for (const nestedFile of nestedPkgFiles) {
    const nestedText = await fs.readText(nestedFile);
    if (!nestedText) continue;
    try {
      const nested = JSON.parse(nestedText) as { scripts?: Record<string, unknown> };
      const nestedTest = nested.scripts?.test;
      if (
        typeof nestedTest === "string" &&
        nestedTest.trim().length > 0 &&
        !/no test specified/i.test(nestedTest)
      ) {
        return undefined;
      }
    } catch {
      continue;
    }
  }

  return 'Tests exist, but package.json does not define a "test" script.';
}
