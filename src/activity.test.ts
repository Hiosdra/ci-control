import assert from "node:assert/strict";
import test from "node:test";
import type { FailedRunItem, JobItem, RunnerInfo } from "../shared/types";
import { MetricsStore, type StoredJobMetric } from "../server/metrics";
import { parseGitHubLogs, errorContext } from "./logs";
import { groupFailures, groupJobs, queueHint } from "./activity";

test("groups workflow runs by full repository and PR, keeping pushes separate", () => {
  const job = (repoFullName: string, runId: number, number?: number) =>
    ({ repoFullName, runId, pr: number ? { number } : null }) as JobItem;
  const groups = groupJobs([
    job("a/web", 1, 60), job("B/web", 2, 60), job("A/Web", 3, 60),
    job("a/web", 4), job("a/web", 5), job("a/web", 4), job("a/web", 6, 61),
  ]);
  assert.deepEqual(groups.map(([, jobs]) => jobs.map((j) => j.runId)), [[1, 3], [2], [4, 4], [5], [6]]);
});

const job = { repoFullName: "Team/web", status: "queued", labels: ["self-hosted", "linux"] };
const runner: RunnerInfo = {
  owner: "team", source: "org_api", name: "test", id: "1", status: "online",
  os: "Linux", labels: ["self-hosted", "Linux", "local"], busy: false, activeJob: null,
};

test("availability uses all labels and only registered runners in the right organization", () => {
  assert.equal(queueHint(job, [runner]), "Idle matches: 1");
  assert.equal(queueHint(job, [{ ...runner, owner: "other" }, { ...runner, source: "inferred" }]), "Availability unknown");
  assert.equal(queueHint(job, [{ ...runner, labels: ["Linux"] }]), "No matching runners");
  assert.equal(queueHint(job, [{ ...runner, busy: true }]), "Matching runners busy");
  assert.equal(queueHint(job, [{ ...runner, status: "offline" }]), "Matching runners offline");
});

test("waiting workflows and missing job details are not treated as runner shortages", () => {
  assert.equal(queueHint({ ...job, status: "waiting" }, [runner]), "Waiting on workflow conditions");
  assert.equal(queueHint({ ...job, labels: [] }, []), "Waiting for job details");
});

test("log diagnostics ignore clean summaries and exclude post-job cleanup", () => {
  const { lines, firstErrorIdx } = parseGitHubLogs([
    "0 errors, 0 failed", "##[group]Tests", "##[endgroup]", "TypeError: missing value",
    "##[error]Another issue", "Post job cleanup.", "##[error]Cleanup failed",
  ].join("\n"));
  assert.equal(lines[firstErrorIdx].text, "TypeError: missing value");
  assert.equal(lines[firstErrorIdx + 1].text, "Another issue");
  assert.equal(errorContext(lines, 4).some((line) => line.isCleanup), false);
  assert.equal(parseGitHubLogs("Post job cleanup.\n##[error]Cleanup failed").firstErrorIdx, -1);
});

test("repeated steps stay within the same repository, workflow and PR", () => {
  const run = (id: number, number: number, repoFullName = "demo/app") => ({
    id, repoFullName, workflowName: "CI", pr: { number },
    failedJobs: [{ name: "test", failedStep: "Verify" }],
  }) as FailedRunItem;
  const groups = groupFailures([run(1, 7), run(2, 8), run(3, 7), run(4, 7, "demo/api")]);
  assert.deepEqual(groups.map((group) => group.map((r) => r.id)), [[1, 3], [2], [4]]);
});

test("radar ranks recurring slowdowns before isolated spikes and keeps pools separate", () => {
  const jobs: StoredJobMetric[] = [];
  function history(jobName: string, runnerName: string, seconds: number[]) {
    for (const duration of seconds) {
      const id = jobs.length + 1;
      jobs.push({ id, runId: id, repo: "demo/web", workflowName: "CI", jobName, runnerName,
        conclusion: "success", durationMs: duration * 1000, queueWaitMs: 0, steps: [],
        completedAt: new Date(Date.now() - (100 - id) * 1000).toISOString(),
        prNumber: 1, htmlUrl: "#" + id });
    }
  }
  history("test", "Hosted Agent", [100, 100, 100, 100, 220, 100, 250]);
  history("test", "other", [100, 100, 100, 100, 100]);
  history("build", "Hosted Agent", [100, 100, 100, 100, 900]);
  const { alerts, pipelines } = new MetricsStore(jobs.reverse()).getSummary();
  assert.deepEqual(alerts.map((a) => [a.jobName, a.recentSlow, a.recentTotal]), [["test", 2, 5], ["build", 1, 5]]);
  assert.equal(alerts[0].jobId, 7);
  assert.equal(alerts[0].trendMs.at(-1), 250000);
  assert.equal(pipelines.find((p) => p.jobName === "build")?.latestUrl, "#17");
});
