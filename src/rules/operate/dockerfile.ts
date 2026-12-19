import { getScanFs } from "../../core/fs";
import type { Finding, Rule } from "../../core/types";
import { findDockerfiles } from "../shared/docker";

interface DockerStage {
  user?: string;
  exposesPorts: boolean;
  hasHealthcheck: boolean;
}

export const dockerfileRule: Rule = {
  id: "operate/dockerfile",
  title: "Dockerfile hardening",
  category: "operate",
  weight: 8,
  async run(context) {
    const fs = await getScanFs(context);
    const dockerfiles = findDockerfiles(fs.files);

    if (dockerfiles.length === 0) {
      return {
        status: "skip",
        findings: [
          {
            severity: "info",
            message: "No Dockerfile found; image checks skipped.",
          },
        ],
      };
    }

    const findings: Finding[] = [];

    for (const path of dockerfiles) {
      const content = await fs.readText(path);
      if (content === undefined) continue;

      const stages = parseDockerStages(content);
      if (stages.length === 0) {
        findings.push({
          severity: "error",
          message: "Dockerfile has no valid FROM stage.",
          path,
          fix: "Define at least one valid FROM instruction.",
        });
        continue;
      }

      const finalStage = stages[stages.length - 1]!;
      if (isRootOrUnsetUser(finalStage.user)) {
        findings.push({
          severity: "error",
          message: "Dockerfile final stage runs as root (no non-root USER set).",
          path,
          fix: "Set a non-root USER (not root or 0) in the final runtime stage.",
        });
      }

      if (stages.length < 2) {
        findings.push({
          severity: "warning",
          message: "Dockerfile does not use a multi-stage build.",
          path,
          fix: "Separate build and runtime stages to shrink the image.",
        });
      }

      if (finalStage.exposesPorts && !finalStage.hasHealthcheck) {
        findings.push({
          severity: "warning",
          message: "Dockerfile exposes a port but defines no HEALTHCHECK.",
          path,
          fix: "Add a HEALTHCHECK instruction so the container runtime can detect unhealthy instances.",
        });
      }
    }

    if (findings.some((finding) => finding.severity === "error")) {
      return { status: "fail", findings };
    }

    if (findings.length > 0) {
      return { status: "warn", findings };
    }

    return { status: "pass", findings: [] };
  },
};

function parseDockerStages(content: string): DockerStage[] {
  const instructions = content
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const stages: DockerStage[] = [];
  const stagesByAlias = new Map<string, DockerStage>();

  for (const instruction of instructions) {
    const fromMatch = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(instruction);
    if (fromMatch) {
      const baseImage = fromMatch[1]!;
      const alias = fromMatch[2]?.toLowerCase();
      const parent = stagesByAlias.get(baseImage.toLowerCase());
      // Copy the config so overrides in one child don't change the base for later stages.
      const stage: DockerStage = parent
        ? { ...parent }
        : {
            user: /:nonroot(?:$|@)/i.test(baseImage) ? "nonroot" : undefined,
            exposesPorts: false,
            hasHealthcheck: false,
          };
      stages.push(stage);
      if (alias) stagesByAlias.set(alias, stage);
      continue;
    }

    const current = stages.at(-1);
    if (!current) continue;

    const userMatch = /^USER\s+(\S+)/i.exec(instruction);
    if (userMatch) current.user = userMatch[1]!;

    if (/^EXPOSE\b/i.test(instruction)) current.exposesPorts = true;

    const healthcheck = /^HEALTHCHECK\s+(\S+)/i.exec(instruction);
    if (healthcheck) current.hasHealthcheck = healthcheck[1]!.toUpperCase() !== "NONE";
  }

  return stages;
}

function isRootOrUnsetUser(user: string | undefined): boolean {
  if (!user) return true;
  const principal = user.split(":")[0]?.trim().toLowerCase() ?? "";
  return principal === "" || principal === "root" || principal === "0";
}
