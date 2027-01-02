import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, mock, test } from "node:test";
import type { DashboardSnapshot } from "../shared/types.js";

// Fake Docker and GitHub: nothing here reaches real runners or the real settings file.
interface FakeRunner { id: number; busy: boolean; custom: string[]; status: string }
const containers = new Set<number>();
const github = new Map<number, FakeRunner>();
let created: number[] = [];
let githubDown = false;
let dockerError = "";
let jobOnDelete: number | null = null;
let nextId = 1;

const services = (args: string[]) =>
  args.filter((a) => /^runner-\d+$/.test(a)).map((a) => Number(a.slice(7)));

function fakeDocker(args: string[], env: NodeJS.ProcessEnv): string {
  if (args.includes("ps")) {
    if (dockerError) throw new Error(dockerError);
    return [...containers].map((i) => JSON.stringify({ ID: `${i}`, Names: `t-runner-${i}`, State: "running" })).join("\n");
  }
  if (args.includes("up")) {
    for (const i of services(args)) {
      assert.ok(!github.get(i)?.busy, `runner ${i} recreated while busy`);
      created.push(i);
      containers.add(i);
      const custom = env.RUNNER_LABELS!.split(",").filter((l) => !["self-hosted", "linux", "x64"].includes(l));
      github.set(i, { id: nextId++, busy: false, custom, status: "online" });
    }
  }
  if (args.includes("rm")) {
    for (const i of services(args)) {
      assert.ok(!github.has(i), `runner ${i} stopped while still registered`);
      containers.delete(i);
    }
  }
  return "";
}

mock.module("node:child_process", {
  namedExports: {
    execFile: (_file: string, args: string[], options: { env?: NodeJS.ProcessEnv }, done: Function) =>
      setImmediate(() => {
        try {
          done(null, { stdout: fakeDocker(args, options.env ?? {}), stderr: "" });
        } catch (err) {
          done(err);
        }
      }),
    execFileSync: () => "",
    execSync: () => "",
  },
});
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ci-control-test-"));
mock.module("./env.js", { namedExports: { APP_ROOT: root, PROJECT_ROOT: root, loadDotEnv: () => {} } });

mock.method(globalThis, "fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
  if (url.endsWith("/registration-token")) return Response.json({ token: "t" });
  if (githubDown) return new Response("{}", { status: 503 });
  const id = Number(url.match(/runners\/(\d+)/)?.[1]);
  const [index, runner] = [...github].find(([, r]) => r.id === id) ?? [];
  if (init.method === "DELETE") {
    if (index === jobOnDelete && runner) runner.busy = true;
    if (runner?.busy) return new Response("{}", { status: 422 });
    github.delete(index!);
    return new Response(null, { status: 204 });
  }
  if (init.method === "PUT") {
    runner!.custom = JSON.parse(init.body!).labels;
    return Response.json({});
  }
  return Response.json({
    runners: [...github].map(([i, r]) => ({
      id: r.id, name: `t-${i}`, status: r.status, busy: r.busy,
      labels: [
        ...["self-hosted", "Linux", "X64"].map((name) => ({ name, type: "read-only" })),
        ...r.custom.map((name) => ({ name, type: "custom" })),
      ],
    })),
  });
});

Object.assign(process.env, { ORG_NAME: "org", RUNNER_NAME_PREFIX: "t", GITHUB_RUNNER_PAT: "x", RUNNER_LABELS: "self-hosted,linux,x64,local" });
const pool = await import("./localRunners.js");

const job = (over: object) => ({ repoFullName: "org/app", status: "queued", labels: ["self-hosted", "local"], runnerName: null, ...over });
const poll = (queued: object[] = [], active: object[] = []) =>
  pool.evaluateAutoDrain({ queuedJobs: queued, activeJobs: active, lastError: null } as unknown as DashboardSnapshot);
const running = () => [...containers].sort();
const setBusy = (...indexes: number[]) => github.forEach((r, i) => (r.busy = indexes.includes(i)));

beforeEach(async () => {
  githubDown = false;
  jobOnDelete = null;
  setBusy();
  await pool.setRunnerCount(0);
  await pool.setFatMode(false);
  await pool.configureRunnerPool(5, 5);
  await pool.configureAutoDrain({ maxRunners: 5, idleMinutes: 5 });
  assert.deepEqual(running(), []);
  created = [];
});

test("a stopped Docker Desktop is distinct from missing permissions", async () => {
  try {
    dockerError = "open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.";
    assert.equal((await pool.getLocalRunnersStatus()).dockerOffline, true);
    dockerError = "open //./pipe/dockerDesktopLinuxEngine: Access is denied.";
    assert.equal((await pool.getLocalRunnersStatus()).dockerOffline, false);
  } finally {
    dockerError = "";
  }
});

test("ignores containers outside the configured pool even with a matching prefix", async () => {
  containers.add(6);
  try {
    const state = await pool.setRunnerCount(1);
    assert.deepEqual(running(), [1, 6]);
    assert.equal(state.runningCount, 1);
  } finally {
    containers.delete(6);
  }
});

test("scaling to 1 keeps the only busy runner, whatever its number", async () => {
  await pool.setRunnerCount(5);
  setBusy(5);
  const state = await pool.setRunnerCount(1);
  assert.deepEqual(running(), [5]);
  assert.equal(state.targetCount, 1);
  assert.deepEqual(github.get(5)!.custom, ["local"]);
});

test("busy runners above the target finish first, take no new jobs, then stop", async () => {
  await pool.setRunnerCount(5);
  setBusy(2, 5);
  let state = await pool.setRunnerCount(1);
  assert.deepEqual(running(), [2, 5]);
  assert.equal(state.targetCount, 1);
  assert.deepEqual(state.containers.filter((c) => c.draining).map((c) => c.runnerName), ["t-5"]);
  assert.deepEqual(github.get(5)!.custom, []);
  await poll();
  assert.deepEqual(running(), [2, 5]);
  setBusy(5); // the "kept" one finishes first, so the other one takes its place
  await poll();
  assert.deepEqual(running(), [5]);
  assert.deepEqual(github.get(5)!.custom, ["local"]);
});

test("stopping all waits for busy runners", async () => {
  await pool.setRunnerCount(3);
  setBusy(2);
  await pool.setRunnerCount(0);
  assert.deepEqual(running(), [2]);
  setBusy();
  await poll();
  assert.deepEqual(running(), []);
});

test("scaling up leaves running containers alone and cancels draining", async () => {
  await pool.setRunnerCount(2);
  setBusy(1, 2);
  await pool.setRunnerCount(1);
  created = [];
  await pool.setRunnerCount(4);
  assert.deepEqual(created, [3, 4]);
  assert.deepEqual(github.get(2)!.custom, ["local"]);
});

test("a job that arrives during the stop is not killed", async () => {
  await pool.setRunnerCount(2);
  jobOnDelete = 2;
  await pool.setRunnerCount(1);
  assert.ok(containers.has(2));
  await poll();
  assert.deepEqual(running(), [2]);
});

test("nothing is stopped while GitHub is unavailable, and it is retried", async () => {
  await pool.setRunnerCount(3);
  githubDown = true;
  await assert.rejects(pool.setRunnerCount(1));
  assert.deepEqual(running(), [1, 2, 3]);
  githubDown = false;
  await poll();
  assert.deepEqual(running(), [1]);
});

test("Fat changes labels of running and busy runners without recreating them", async () => {
  await pool.setRunnerCount(2);
  setBusy(1);
  created = [];
  await pool.setFatMode(true);
  assert.deepEqual([1, 2].map((i) => github.get(i)!.custom), [["local", "fat-operation"], ["local", "fat-operation"]]);
  await pool.setFatMode(false);
  assert.deepEqual([1, 2].map((i) => github.get(i)!.custom), [["local"], ["local"]]);
  assert.deepEqual(created, []);
});

test("Fat toggled while GitHub is unavailable is applied later", async () => {
  await pool.setRunnerCount(1);
  githubDown = true;
  await assert.rejects(pool.setFatMode(true));
  githubDown = false;
  await poll();
  assert.deepEqual(github.get(1)!.custom, ["local", "fat-operation"]);
});

test("with Auto on, the number is a limit; toggling Auto starts and stops nothing", async () => {
  await pool.setRunnerCount(2);
  created = [];
  let state = await pool.configureAutoDrain({ enabled: true });
  assert.equal(state.targetCount, 5);
  state = await pool.setRunnerCount(3);
  assert.equal(state.targetCount, 3);
  assert.deepEqual([state.runningCount, created], [2, []]);
  await poll(Array.from({ length: 6 }, () => job({})));
  assert.deepEqual(running(), [1, 2, 3]);
  state = await pool.configureAutoDrain({ enabled: false });
  assert.deepEqual([state.targetCount, state.runningCount], [3, 3]);
  await poll();
  assert.deepEqual(running(), [1, 2, 3]);
});

test("Auto stops spare runners while another one still works", async (t) => {
  await pool.setRunnerCount(3);
  await pool.configureAutoDrain({ enabled: true });
  setBusy(3);
  const active = [job({ status: "in_progress", runnerName: "t-3" })];
  await poll([], active);
  t.mock.method(Date, "now", (() => { const later = Date.now() + 6 * 60_000; return () => later; })());
  await poll([], active);
  assert.deepEqual(running(), [3]);
  assert.deepEqual(github.get(3)!.custom, ["local"]);
});

test("capacity bounds both modes and keeps busy high-numbered runners", async () => {
  await pool.configureRunnerPool(12, 8);
  assert.equal((await pool.setRunnerCount(12)).runningCount, 12);
  setBusy(12);
  await pool.configureRunnerPool(1, 8);
  await poll();
  assert.deepEqual(running(), [12]);
  assert.equal((await pool.setRunnerCount(9)).targetCount, 1);
  const state = await pool.configureAutoDrain({ enabled: true, maxRunners: 9 });
  assert.equal(state.autoDrain.maxRunners, 1);
  assert.equal(state.autoDrain.idleMinutes, 8);
  assert.deepEqual(running(), [12]);
});

test("settings persist offline and reject invalid limits", async () => {
  dockerError = "docker.sock: connection refused";
  try {
    await pool.configureRunnerPool(8, 15);
    await assert.rejects(pool.configureRunnerPool(13, 1));
    await assert.rejects(pool.configureRunnerPool(0, 5));
    await assert.rejects(pool.configureRunnerPool(2, 61));
    const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "runner-settings.json"), "utf8"));
    assert.deepEqual([saved.capacity, saved.autoDrainIdleMinutes, saved.autoDrainMaxRunners], [8, 15, 8]);
  } finally {
    dockerError = "";
  }
});
