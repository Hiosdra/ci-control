import { settings } from "./repos.js";
import fs from "node:fs";
import path from "node:path";
import type {
  CacheMissAlert,
  PerfRadarSummary,
  PipelinePerfSummary,
  RunnerPerfSummary,
  StepMetric,
} from "../shared/types.js";
import { PROJECT_ROOT } from "./env.js";

export interface StoredJobMetric {
  id: number;
  runId: number;
  repo: string;
  workflowName: string;
  jobName: string;
  runnerName: string | null;
  conclusion: string;
  queueWaitMs: number;
  durationMs: number;
  completedAt: string;
  htmlUrl: string;
  prNumber?: number;
  steps: StepMetric[];
}

const DATA_DIR = path.join(PROJECT_ROOT, "data");
const METRICS_FILE = path.join(DATA_DIR, "metrics.json");
const MAX_STORED_JOBS = 2000;
const RETENTION_MS = 14 * 24 * 3600_000;
const CACHE_STEP_PATTERN =
  /\b(cache|restore|install|deps|dependencies|build|compile|emscripten|wasm|cargo|pnpm|npm|yarn|playwright|set up node|set up go)\b/i;
const IGNORED_STEP_PATTERN = /^(Post |Set up job$|Complete job$|Run actions\/checkout$)/i;

export function classifyRunnerPool(runnerName: string | null): string {
  if (!runnerName) return "unknown";
  const localPrefix = process.env.RUNNER_NAME_PREFIX?.trim() || "ci-control-local";
  if (runnerName.startsWith(localPrefix + "-")) return "local-pc";
  for (const [prefix, pool] of Object.entries(settings.runnerPools ?? {})) {
    if (runnerName.startsWith(prefix)) return pool;
  }
  if (/^GitHub Actions|Hosted Agent/i.test(runnerName)) return "gh-hosted";
  return "other";
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function compareAlerts(a: CacheMissAlert, b: CacheMissAlert) {
  const cost = (alert: CacheMissAlert) =>
    Math.max(alert.durationMs - alert.p50DurationMs, alert.slowStep?.deltaMs ?? 0);
  return Number(b.recentSlow >= 2) - Number(a.recentSlow >= 2)
    || cost(b) - cost(a)
    || Date.parse(b.completedAt) - Date.parse(a.completedAt);
}

export class MetricsStore {
  private byId = new Map<number, StoredJobMetric>();
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  // Global p50 per (repo:jobName) — used for runner-pool speed comparison & ETA fallback
  private globalJobP50 = new Map<string, number>();
  // Pool-specific p50 per (repo:jobName:pool) — prevents faster local-pc from causing false alarms on remote runners
  private poolJobP50 = new Map<string, number>();
  private poolStepP50 = new Map<string, number>();

  constructor(initial?: StoredJobMetric[]) {
    if (initial) this.byId = new Map(initial.map((job) => [job.id, job]));
    else this.load();
    this.recomputeBaselines();
  }

  private load() {
    try {
      if (!fs.existsSync(METRICS_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(METRICS_FILE, "utf8")) as StoredJobMetric[];
      if (!Array.isArray(raw)) return;
      const cutoff = Date.now() - RETENTION_MS;
      for (const item of raw) {
        if (item && typeof item.id === "number" && new Date(item.completedAt).getTime() >= cutoff) {
          const qualifiedRepo = item.htmlUrl?.match(/^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\//)?.[1];
          this.byId.set(item.id, { ...item, repo: qualifiedRepo ?? item.repo });
        }
      }
    } catch {
      // Ignore corrupt file and start fresh
    }
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 3000);
    this.saveTimer.unref();
  }

  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const list = Array.from(this.byId.values())
        .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
        .slice(0, MAX_STORED_JOBS);
      const tmp = `${METRICS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list), "utf8");
      fs.renameSync(tmp, METRICS_FILE);
    } catch {
      // non-fatal
    }
  }

  recordJobs(jobs: StoredJobMetric[]) {
    let added = false;
    const cutoff = Date.now() - RETENTION_MS;
    for (const j of jobs) {
      if (this.byId.has(j.id)) continue;
      if (j.durationMs <= 0 || j.durationMs > 6 * 3600_000) continue;
      if (new Date(j.completedAt).getTime() < cutoff) continue;
      this.byId.set(j.id, j);
      added = true;
    }

    if (added) {
      if (this.byId.size > MAX_STORED_JOBS) {
        const sorted = Array.from(this.byId.values()).sort(
          (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime()
        );
        this.byId = new Map(sorted.slice(0, MAX_STORED_JOBS).map((x) => [x.id, x]));
      }
      this.recomputeBaselines();
      this.dirty = true;
      this.scheduleSave();
    }
  }

  private recomputeBaselines() {
    const globalJobs = new Map<string, number[]>();
    const poolJobs = new Map<string, number[]>();
    const poolSteps = new Map<string, number[]>();

    for (const j of this.byId.values()) {
      if (j.conclusion !== "success") continue;
      const jk = `${j.repo}:${j.jobName}`;
      const pool = classifyRunnerPool(j.runnerName);
      const pjk = `${jk}:${pool}`;

      const gl = globalJobs.get(jk) ?? [];
      gl.push(j.durationMs);
      globalJobs.set(jk, gl);

      const pl = poolJobs.get(pjk) ?? [];
      pl.push(j.durationMs);
      poolJobs.set(pjk, pl);

      for (const s of j.steps) {
        if (s.durationMs <= 0 || IGNORED_STEP_PATTERN.test(s.name)) continue;
        const psk = `${pjk}:${s.name}`;
        const sl = poolSteps.get(psk) ?? [];
        sl.push(s.durationMs);
        poolSteps.set(psk, sl);
      }
    }

    this.globalJobP50.clear();
    for (const [k, list] of globalJobs.entries()) {
      if (list.length < 2) continue;
      list.sort((a, b) => a - b);
      this.globalJobP50.set(k, percentile(list, 0.5));
    }

    this.poolJobP50.clear();
    for (const [k, list] of poolJobs.entries()) {
      if (list.length < 3) continue;
      list.sort((a, b) => a - b);
      this.poolJobP50.set(k, percentile(list, 0.5));
    }

    this.poolStepP50.clear();
    for (const [k, list] of poolSteps.entries()) {
      if (list.length < 3) continue;
      list.sort((a, b) => a - b);
      this.poolStepP50.set(k, percentile(list, 0.5));
    }
  }

  getJobP50(repo: string, jobName: string, runnerName?: string | null): number | null {
    if (runnerName) {
      const pool = classifyRunnerPool(runnerName);
      const poolVal = this.poolJobP50.get(`${repo}:${jobName}:${pool}`);
      if (poolVal !== undefined) return poolVal;
    }
    return this.globalJobP50.get(`${repo}:${jobName}`) ?? null;
  }

  getLiveSlowWarning(
    repo: string,
    jobName: string,
    runnerName: string | null,
    elapsedMs: number,
    currentStepName: string | null,
    currentStepElapsedMs: number | null
  ): { ratio: number; p50Ms: number; slowStepName?: string } | null {
    const pool = classifyRunnerPool(runnerName);
    const p50 = this.poolJobP50.get(`${repo}:${jobName}:${pool}`);
    if (p50 && p50 >= 30_000 && elapsedMs >= p50 * 2.0 && elapsedMs - p50 >= 90_000) {
      return {
        ratio: Math.round((elapsedMs / p50) * 10) / 10,
        p50Ms: p50,
        slowStepName: currentStepName ?? undefined,
      };
    }
    if (
      currentStepName &&
      !IGNORED_STEP_PATTERN.test(currentStepName) &&
      currentStepElapsedMs &&
      currentStepElapsedMs >= 90_000
    ) {
      const stepP50 = this.poolStepP50.get(`${repo}:${jobName}:${pool}:${currentStepName}`);
      if (stepP50 && stepP50 >= 20_000 && currentStepElapsedMs >= stepP50 * 2.5) {
        return {
          ratio: Math.round((currentStepElapsedMs / stepP50) * 10) / 10,
          p50Ms: stepP50,
          slowStepName: currentStepName,
        };
      }
    }
    return null;
  }

  getSummary(): PerfRadarSummary {
    const all = Array.from(this.byId.values()).filter((j) => j.conclusion === "success");
    const sevenDaysAgo = Date.now() - 7 * 24 * 3600_000;

    // 1. Pipeline summaries
    const byPipeline = new Map<string, StoredJobMetric[]>();
    for (const j of all) {
      const k = `${j.repo}:${j.jobName}`;
      const list = byPipeline.get(k) ?? [];
      list.push(j);
      byPipeline.set(k, list);
    }

    const pipelines: PipelinePerfSummary[] = [];
    for (const list of byPipeline.values()) {
      list.sort((a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime());
      const durations = list.map((x) => x.durationMs).sort((a, b) => a - b);
      const p50Ms = percentile(durations, 0.5);
      const p90Ms = percentile(durations, 0.9);
      const latest = list[list.length - 1];
      const latestPoolP50 =
        this.poolJobP50.get(`${latest.repo}:${latest.jobName}:${classifyRunnerPool(latest.runnerName)}`) ??
        p50Ms;
      const avgQueueWaitMs = Math.round(
        list.reduce((acc, x) => acc + Math.max(0, x.queueWaitMs), 0) / list.length
      );
      const ratioToP50 = latestPoolP50 > 0 ? Math.round((latest.durationMs / latestPoolP50) * 100) / 100 : 1;
      pipelines.push({
        repo: list[0].repo,
        jobName: list[0].jobName,
        sampleCount: list.length,
        p50Ms,
        p90Ms,
        latestMs: latest.durationMs,
        latestUrl: latest.htmlUrl,
        avgQueueWaitMs,
        trendMs: list.slice(-10).map((x) => x.durationMs),
        ratioToP50,
      });
    }

    pipelines.sort((a, b) => b.p50Ms - a.p50Ms);

    // 2. Pool-aware Cache Miss & Regression Alerts (last 7 days, deduplicated per repo+job+PR)
    const rawAlerts: CacheMissAlert[] = [];
    const histories = new Map<string, StoredJobMetric[]>();
    const historyKey = (job: StoredJobMetric | CacheMissAlert) =>
      JSON.stringify([job.repo, job.workflowName, job.jobName, classifyRunnerPool(job.runnerName)]);
    for (const j of all) {
      if (new Date(j.completedAt).getTime() < sevenDaysAgo) continue;
      const pool = classifyRunnerPool(j.runnerName);
      const pjk = `${j.repo}:${j.jobName}:${pool}`;
      const p50 = this.poolJobP50.get(pjk);
      if (!p50 || p50 < 25_000) continue;

      const history = histories.get(historyKey(j)) ?? [];
      history.push(j);
      histories.set(historyKey(j), history);
      let worstStep: CacheMissAlert["slowStep"] = null;
      for (const s of j.steps) {
        if (IGNORED_STEP_PATTERN.test(s.name)) continue;
        const sp50 = this.poolStepP50.get(`${pjk}:${s.name}`);
        if (!sp50 || sp50 < 15_000) continue;
        const delta = s.durationMs - sp50;
        if (s.durationMs >= sp50 * 2.5 && delta >= 90_000) {
          if (!worstStep || delta > worstStep.deltaMs) {
            worstStep = {
              name: s.name,
              durationMs: s.durationMs,
              p50Ms: sp50,
              deltaMs: delta,
            };
          }
        }
      }

      const ratio = Math.round((j.durationMs / p50) * 10) / 10;
      const jobIsSlow = j.durationMs >= p50 * 2.0 && j.durationMs - p50 >= 90_000;
      if (!jobIsSlow && !worstStep) continue;

      const isCacheMiss = Boolean(worstStep && CACHE_STEP_PATTERN.test(worstStep.name));
      rawAlerts.push({
        jobId: j.id,
        repo: j.repo,
        workflowName: j.workflowName,
        jobName: j.jobName,
        runnerName: j.runnerName,
        runnerPool: pool,
        htmlUrl: j.htmlUrl,
        prNumber: j.prNumber,
        completedAt: j.completedAt,
        durationMs: j.durationMs,
        p50DurationMs: p50,
        ratio,
        slowStep: worstStep,
        recentSlow: 0,
        recentTotal: 0,
        trendMs: [],
        kind: isCacheMiss ? "cache_miss" : "regression",
      });
    }

    rawAlerts.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

    // Deduplicate retries: keep latest alert per (repo, jobName, prNumber ?? jobId)
    const slowIds = new Set(rawAlerts.map((alert) => alert.jobId));
    for (const history of histories.values()) history.sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt));
    const seenAlertKeys = new Set<string>();
    const alerts: CacheMissAlert[] = [];
    for (const a of rawAlerts) {
      const dedupeKey = JSON.stringify([historyKey(a), a.prNumber ? "pr" + a.prNumber : a.jobId]);
      if (seenAlertKeys.has(dedupeKey)) continue;
      seenAlertKeys.add(dedupeKey);
      const history = histories.get(historyKey(a))!;
      const recent = history.slice(-5);
      a.recentTotal = recent.length;
      a.recentSlow = recent.filter((j) => slowIds.has(j.id)).length;
      a.trendMs = history.slice(-10).map((j) => j.durationMs);
      alerts.push(a);
    }

    alerts.sort(compareAlerts);

    // 3. Runner Pool speed comparison (grouped by pool: local-pc vs remote pools vs gh-hosted)
    const byPool = new Map<string, { ratios: number[]; durations: number[] }>();
    for (const j of all) {
      if (!j.runnerName) continue;
      const p50 = this.globalJobP50.get(`${j.repo}:${j.jobName}`);
      if (!p50 || p50 < 20_000) continue;
      const pool = classifyRunnerPool(j.runnerName);
      const entry = byPool.get(pool) ?? { ratios: [], durations: [] };
      entry.ratios.push(j.durationMs / p50);
      entry.durations.push(j.durationMs);
      byPool.set(pool, entry);
    }

    const runners: RunnerPerfSummary[] = Array.from(byPool.entries())
      .map(([runnerName, v]) => ({
        runnerName,
        jobCount: v.ratios.length,
        avgRatioToP50:
          Math.round((v.ratios.reduce((a, b) => a + b, 0) / v.ratios.length) * 100) / 100,
        avgDurationMs: Math.round(
          v.durations.reduce((a, b) => a + b, 0) / v.durations.length
        ),
      }))
      .sort((a, b) => a.avgRatioToP50 - b.avgRatioToP50);

    const avgQueueWaitMs =
      all.length > 0
        ? Math.round(all.reduce((acc, x) => acc + Math.max(0, x.queueWaitMs), 0) / all.length)
        : 0;
    const avgRunDurationMs =
      all.length > 0
        ? Math.round(all.reduce((acc, x) => acc + x.durationMs, 0) / all.length)
        : 0;

    return {
      totalSamples: all.length,
      alerts: alerts.slice(0, 25),
      pipelines: pipelines.slice(0, 40),
      runners,
      avgQueueWaitMs,
      avgRunDurationMs,
    };
  }
}
