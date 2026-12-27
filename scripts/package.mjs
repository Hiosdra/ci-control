import { build } from "vite";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = "npm-package";
const { name, version, license } = JSON.parse(readFileSync("package.json", "utf8"));
mkdirSync(out, { recursive: true });
for (const dir of ["dist", "dist-demo"]) {
  await build({
    configFile: dir === "dist" ? "vite.config.ts" : "demo/vite.config.mjs",
    envDir: false,
    build: { outDir: join(out, dir), emptyOutDir: true },
  });
}
for (const file of ["LICENSE", "docker-compose.runners.yml"]) {
  copyFileSync(file, join(out, file));
}
copyFileSync("scripts/cli.mjs", join(out, "cli.mjs"));
copyFileSync("scripts/npm-readme.md", join(out, "README.md"));
const repo = "https://github.com/Hiosdra/ci-control";
writeFileSync(join(out, "package.json"), JSON.stringify({
  name, version, license,
  description: "Local dashboard for GitHub Actions, pull requests and self-hosted runners",
  homepage: repo,
  repository: { type: "git", url: "git+" + repo + ".git" },
  bugs: { url: repo + "/issues" },
  type: "module",
  engines: { node: ">=24" },
  bin: { "ci-control": "cli.mjs" },
  files: [
    "cli.mjs", "docker-compose.runners.yml",
    ...["doctor", "env", "github", "index", "localRunners", "metrics", "repos"].map(name => "server/" + name + ".js"),
    ...["dist", "dist-demo"].flatMap(dir =>
      ["index.html", "favicon.svg", "favicon.ico", "assets/*.js", "assets/*.css"].map(f => dir + "/" + f)),
  ],
}, null, 2) + "\n");
