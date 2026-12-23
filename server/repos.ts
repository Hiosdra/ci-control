import fs from "node:fs";
import path from "node:path";
import type { RepoConfig, RepoGroup } from "../shared/types.js";
import { PROJECT_ROOT } from "./env.js";

const configPath = path.join(PROJECT_ROOT, "ci.local.json");
export const settings: {
  groups?: Record<string, RepoGroup>;
  aliases?: Record<string, string>;
  previews?: Record<string, string>;
  runnerPools?: Record<string, string>;
} = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};

export function classifyRepo(fullName: string): RepoGroup {
  return settings.groups?.[fullName.toLowerCase()] ?? "personal";
}

export function previewUrl(fullName: string, prNumber: number): string | undefined {
  const pattern = settings.previews?.[fullName.toLowerCase()];
  if (!pattern) return;
  const url = new URL(pattern.replaceAll("{number}", String(prNumber)));
  return url.protocol === "https:" ? url.href : undefined;
}

export function loadReposConfig(): RepoConfig[] {
  const file = process.env.REPOS_JSON_PATH?.trim();
  if (!file) return [];

  const raw = JSON.parse(fs.readFileSync(path.resolve(PROJECT_ROOT, file), "utf8")) as {
    projects: Array<{ name: string; repository: string; role?: string }>;
  };
  return raw.projects.map((project) => ({
    name: project.name,
    fullName: project.repository,
    group: classifyRepo(project.repository),
    scope: "configured",
    role: project.role ?? "",
  }));
}
