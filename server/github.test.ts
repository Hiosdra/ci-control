import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("PR checks follow the current commit beyond the recent runs window", async t => {
  const root = mkdtempSync(join(tmpdir(), "ci-poll-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mock.module("./env.js", { namedExports: { PROJECT_ROOT: root, loadDotEnv() {} } });
  process.env.GITHUB_TOKEN = "test";
  const { GitHubPoller } = await import("./github.js");
  const repo = { name: "example", fullName: "org/example", group: "personal", scope: "configured", role: "" } as const;
  const poller = new GitHubPoller([repo]);
  const pulls = ["pass", "fail", "new", "recent"].map((sha, i) => ({
    number: i + 1, head: { sha, ref: "branch-" + i }, base: { ref: "main" },
    updated_at: "2026-01-01", created_at: "2026-01-01",
  }));
  const run = (id: number, head_sha: string, conclusion = "success") => ({
    id, head_sha, workflow_id: 1, status: "completed", conclusion, created_at: "2026-01-01",
    updated_at: "2026-01-01", name: "Build", head_branch: "branch-2",
  });
  const lookups: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/user") return Response.json({ login: "tester" });
    if (url.pathname === "/user/repos") return Response.json([{ full_name: repo.fullName, owner: { type: "User" } }]);
    if (url.pathname === "/search/issues") return Response.json({ items: [] }, { headers: {
      "x-ratelimit-resource": "search", "x-ratelimit-limit": "30",
      "x-ratelimit-remaining": "29", "x-ratelimit-reset": "1900000000",
    } });
    if (url.pathname.endsWith("/pulls")) return Response.json(pulls);
    if (url.pathname.endsWith("/actions/runs")) {
      const sha = url.searchParams.get("head_sha");
      if (sha) {
        lookups.push(sha);
        return Response.json({ workflow_runs: sha === "new" ? [] : [run(sha === "fail" ? 90 : 91, sha, sha === "fail" ? "failure" : "success")] });
      }
      const recent = Array.from({ length: 19 }, (_, i) => run(i, "old"));
      return Response.json({ workflow_runs: [run(20, "recent"), ...recent] });
    }
    if (url.pathname.endsWith("/jobs")) return Response.json({ jobs: [] });
    return Response.json([]);
  });
  for (let i = 0; i < 2; i++) {
    const state = await poller.poll();
    assert.equal(state.lastError, null);
    assert.deepEqual(Object.fromEntries(state.openPrs.map(pr => [pr.number, pr.ciStatus])),
      { 1: "passing", 2: "failing", 3: "none", 4: "passing" });
  }
  assert.deepEqual(lookups.sort(), ["fail", "new", "pass"]);
});
