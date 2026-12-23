import { spawnSync } from "node:child_process";
import { loadDotEnv } from "./env.js";

loadDotEnv();
const env = process.env;
function available(command: string, ...args: string[]) {
  return spawnSync(command, args, { stdio: "ignore", timeout: 5000 }).status === 0;
}
function problem(message: string) {
  console.error("Check:", message);
  process.exitCode = 1;
}

console.log("Node", process.version);
if (Number(process.versions.node.split(".")[0]) < 24) problem("Use Node.js 24.");
if (env.GITHUB_TOKEN?.trim()) console.log("GitHub token configured (permissions unverified).");
else if (available("gh", "auth", "token")) console.log("GitHub CLI credential available.");
else console.log("Demo available. To connect GitHub, install gh and run gh auth login.");

for (const flag of ["CI_ALLOW_ACTIONS", "CI_ALLOW_RUNNERS"]) {
  if (env[flag] && !["true", "false"].includes(env[flag]!)) problem(flag + " expects true or false.");
  console.log(flag, env[flag] === "true" ? "enabled" : "disabled");
}
if (env.CI_ALLOW_RUNNERS === "true") {
  if (!env.ORG_NAME?.trim()) problem("Set ORG_NAME for local runners.");
  if (!available("docker", "info")) problem("Start Docker or check daemon access.");
  if (!available("docker", "compose", "version")) problem("Install Docker Compose.");
}
const port = Number(env.PORT ?? 4319);
if (!Number.isInteger(port) || port < 1 || port > 65535) problem("Invalid PORT.");

try {
  const { loadReposConfig } = await import("./repos.js");
  console.log("Configured repositories:", loadReposConfig().length);
} catch {
  problem("Check ci.local.json and the file referenced by REPOS_JSON_PATH.");
}
