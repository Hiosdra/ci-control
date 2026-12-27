import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { chromium } from "@playwright/test";

const cwd = mkdtempSync(join(tmpdir(), "ci-control test "));
const env = { ...process.env, CI_CONTROL_HOME: join(cwd, "settings") };
for (const key of Object.keys(env)) {
  if (/^(GH_|GITHUB_|CI_ALLOW_|REPOS_JSON_PATH|PORT$)/i.test(key)) delete env[key];
}
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, env, encoding: "utf8" });
async function check(browser, demo) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  socket.close();
  await once(socket, "close");
  const base = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["node_modules/ci-control/cli.mjs", ...(demo ? ["--demo"] : [])], {
    cwd, env: { ...env, PORT: port, PATH: "" }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(15000) });
    assert.ok(ready.toString().includes(base));
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(base);
    if (demo) {
      await page.locator(".pr-row").first().hover();
      await page.locator(".pr-pin").first().click();
      await page.locator(".failure-preview button").first().click();
      await page.locator(".log-row").first().waitFor();
    } else {
      await page.getByRole("region", { name: "Connect GitHub" }).waitFor();
      const state = await (await fetch(base + "/api/state")).json();
      assert.deepEqual(state.access, { actions: false, runners: false });
      assert.equal(state.authSource, "none");
    }
    await page.close();
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
}

try {
  const [pkg] = Object.values(JSON.parse(npm("pack", resolve("npm-package"), "--json")));
  for (const { path } of pkg.files) {
    assert.match(path, /^(LICENSE|README\.md|package\.json|cli\.mjs|docker-compose\.runners\.yml|server\/\w+\.js|dist(-demo)?\/(assets\/[\w-]+\.(js|css)|favicon\.(ico|svg)|index\.html))$/);
  }
  writeFileSync(join(cwd, ".env"), "CI_ALLOW_ACTIONS=true\nCI_ALLOW_RUNNERS=true\n");
  npm("install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + pkg.filename);
  assert.equal(npm("exec", "--offline", "--", "ci-control", "--version").trim(), pkg.version);
  const diagnostics = npm("exec", "--offline", "--", "ci-control", "--doctor");
  assert.match(diagnostics, /CI_ALLOW_ACTIONS disabled/);
  assert.match(diagnostics, /CI_ALLOW_RUNNERS disabled/);
  const browser = await chromium.launch({ channel: process.env.CI_BROWSER || undefined });
  try {
    await check(browser, true);
    await check(browser, false);
  } finally {
    await browser.close();
  }
  console.log("Packed CLI, demo and read-only onboarding passed.");
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
