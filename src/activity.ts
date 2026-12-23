import type { FailedRunItem, JobItem, RunnerInfo } from "../shared/types";

export function prKey(repo: string, number: number) {
  return `${repo.toLowerCase()}#${number}`;
}

export function relatedPr(item: Pick<JobItem, "repoFullName" | "pr">) {
  return item.pr ? prKey(item.repoFullName, item.pr.number) : null;
}

// Keep unrelated pushes separate, even when they share a branch or title.
export function groupJobs(jobs: JobItem[]) {
  const groups = new Map<string, JobItem[]>();
  for (const job of jobs) {
    const key = relatedPr(job) ?? `${job.repoFullName}:${job.runId}`;
    const group = groups.get(key);
    if (group) group.push(job);
    else groups.set(key, [job]);
  }
  return Array.from(groups.entries());
}

export function queueHint(job: Pick<JobItem, "status" | "labels" | "repoFullName">, runners: RunnerInfo[]) {
  if (job.status === "waiting" || job.status === "pending") return "Waiting on workflow conditions";
  if (!job.labels.length) return "Waiting for job details";
  const labels = job.labels.map((label) => label.toLowerCase());
  const owner = job.repoFullName.split("/")[0].toLowerCase();
  const known = runners.filter((r) => r.owner.toLowerCase() === owner && r.source === "org_api");
  const matches = known.filter((r) => {
    const available = new Set(r.labels.map((label) => label.toLowerCase()));
    return labels.every((label) => available.has(label));
  });
  if (!matches.length) {
    return known.length && labels.includes("self-hosted") ? "No matching runners" : "Availability unknown";
  }
  const online = matches.filter((r) => r.status === "online");
  if (!online.length) return "Matching runners offline";
  const free = online.filter((r) => !r.busy).length;
  return free ? `Idle matches: ${free}` : "Matching runners busy";
}

// A shared step is a useful grouping hint, not proof of an identical root cause.
export function groupFailures(runs: FailedRunItem[]) {
  const groups = new Map<string, FailedRunItem[]>();
  for (const run of runs) {
    const job = run.failedJobs[0];
    const key = JSON.stringify([run.repoFullName, run.workflowName, run.pr?.number ?? run.headBranch,
      job?.name, job?.failedStep ?? run.id]);
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  return Array.from(groups.values());
}
