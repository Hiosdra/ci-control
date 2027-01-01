import { execFileSync } from "node:child_process";
import type {
  DashboardSnapshot,
  FailedJobRef,
  FailedRunItem,
  JobItem,
  OpenPrItem,
  PerfRadarSummary,
  PrContext,
  RateLimitInfo,
  RepoConfig,
  RepoSummary,
  RunnerInfo,
} from "../shared/types.js";
import { loadDotEnv } from "./env.js";
import { MetricsStore, type StoredJobMetric } from "./metrics.js";
import { classifyRepo, previewUrl } from "./repos.js";

interface GhRun {
  id: number;
  name: string;
  workflow_id: number;
  display_title: string;
  run_number: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  updated_at: string;
  run_started_at?: string;
  head_branch: string;
  head_sha: string;
  event: string;
  actor?: { login: string; avatar_url?: string };
  head_commit?: { message?: string };
  pull_requests?: Array<{ number: number; head?: { ref?: string }; base?: { ref?: string } }>;
}

interface GhJobStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at?: string | null;
  completed_at?: string | null;
}

interface GhJob {
  id: number;
  run_id: number;
  run_attempt?: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  runner_name: string | null;
  runner_group_name: string | null;
  labels: string[];
  steps?: GhJobStep[];
}

interface GhPull {
  number: number;
  title: string;
  html_url: string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  labels?: Array<{ name: string; color: string }>;
  user?: { login: string; avatar_url?: string };
  head: { ref: string; sha: string };
  base: { ref: string };
}

interface GhReadyForReviewResponse {
  data?: {
    markPullRequestReadyForReview?: { pullRequest?: { isDraft: boolean; state: string } };
  };
  errors?: Array<{ message: string; type?: string }>;
}

interface GhOrgRunner {
  id: number;
  name: string;
  os: string;
  status: "online" | "offline";
  busy: boolean;
  labels: Array<{ name: string }>;
}

interface GhUserRepo {
  name: string;
  full_name: string;
  owner: { type: string };
  default_branch: string;
  archived: boolean;
  pushed_at: string | null;
  description: string | null;
}

interface GhSearchIssuesResp {
  items?: Array<{ repository_url?: string }>;
}

interface PerRepoPollResult {
  activeJobs: JobItem[];
  queuedJobs: JobItem[];
  failedRuns: FailedRunItem[];
  openPrs: OpenPrItem[];
  summary: RepoSummary;
}

const OTHER_DISCOVERY_INTERVAL_MS = 60_000;
const OTHER_ACTIVE_WINDOW_MS = 14 * 24 * 3600_000;

interface CacheEntry<T> {
  etag: string | null;
  data: T;
  checkedAt: number;
}

const ACTIVE_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);
const FAILURE_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);
const MAX_ETAG_CACHE = 500;
const MAX_OBSERVED_RUNNERS = 100;
const MAX_LOG_BYTES = 512 * 1024;
const RECENT_RUNS = 20;

export class HttpStatusError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function resolveGitHubToken(): { token: string | null; source: "env" | "gh_cli" | "none" } {
  loadDotEnv();
  if (process.env.GITHUB_TOKEN?.trim()) {
    return { token: process.env.GITHUB_TOKEN.trim(), source: "env" };
  }
  try {
    const token = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (token) return { token, source: "gh_cli" };
  } catch {
    // gh CLI not available or not authenticated
  }
  return { token: null, source: "none" };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  async function next() {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
}

function firstLine(msg?: string): string {
  if (!msg) return "";
  return msg.split(/\r?\n/)[0].trim();
}

export class GitHubPoller {
  private configuredRepos: RepoConfig[];
  private otherRepos: RepoConfig[] = [];
  private repoByFullName: Map<string, RepoConfig>;
  private repoByShortName: Map<string, RepoConfig>;
  private otherRepoResults = new Map<string, PerRepoPollResult>();
  private lastOtherPollAt = 0;
  private token: string | null = null;
  private authSource: "env" | "gh_cli" | "none" = "none";
  private currentUser: string | null = null;
  private userFetched = false;
  private etagCache = new Map<string, CacheEntry<unknown>>();
  private completedJobsCache = new Map<string, GhJob[]>();
  private metrics = new MetricsStore();
  private rateLimit: RateLimitInfo | null = null;
  private backoffUntilMs = 0;
  private organizations: string[] = [];
  private deniedRunnerOrgs = new Map<string, number>();
  private observedRunners = new Map<string, { owner: string; name: string; labels: string[]; lastSeenAt: string }>();
  private pollIntervalMs: number;
  private inFlightPoll: Promise<DashboardSnapshot> | null = null;
  private readonly prsReadiedDuringPoll: Array<{ repoFullName: string; number: number }> = [];
  private pendingFollowUp = false;
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<(snapshot: DashboardSnapshot) => void>();
  private snapshot: DashboardSnapshot;

  constructor(repos: RepoConfig[], pollIntervalMs = 15000) {
    this.configuredRepos = repos;
    this.repoByFullName = new Map(repos.map((r) => [r.fullName, r]));
    this.repoByShortName = new Map(repos.map((r) => [r.name, r]));
    this.pollIntervalMs = pollIntervalMs;
    const resolved = resolveGitHubToken();
    this.token = resolved.token;
    this.authSource = resolved.source;

    this.snapshot = {
      organizations: [],
      currentUser: null,
      updatedAt: new Date().toISOString(),
      pollIntervalMs,
      polling: false,
      authSource: this.authSource,
      orgRunnersAccess: "ok",
      rateLimit: null,
      lastError: this.token
        ? null
        : "Missing GitHub token. Run `gh auth login` or set GITHUB_TOKEN in .env.",
      perfAlertCount: this.metrics.getSummary().alerts.length,
      activeJobs: [],
      queuedJobs: [],
      failedRuns: [],
      openPrs: [],
      runners: [],
      repos: repos.map((r) => ({
        name: r.name,
        fullName: r.fullName,
        group: r.group,
        scope: r.scope,
        role: r.role,
        masterStatus: "unknown",
        runningJobs: 0,
        queuedJobs: 0,
        activeFailures: 0,
        openPrs: 0,
        lastRunAt: null,
        htmlUrl: `https://github.com/${r.fullName}`,
      })),
    };
  }

  getSnapshot(): DashboardSnapshot {
    return this.snapshot;
  }

  getPerfSummary(): PerfRadarSummary {
    return this.metrics.getSummary();
  }

  flushMetrics() {
    this.metrics.flush();
  }

  subscribe(listener: (snapshot: DashboardSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  start() {
    void this.poll(false);
    this.timer = setInterval(() => {
      if (Date.now() < this.backoffUntilMs) return;
      void this.poll(false);
    }, this.pollIntervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private resolveTrackedRepo(repoKey: string): RepoConfig {
    const found = this.repoByFullName.get(repoKey) ?? this.repoByShortName.get(repoKey);
    if (!found) {
      throw new HttpStatusError(400, `Unknown repository: ${repoKey}`);
    }
    return found;
  }

  private async listPages<T>(endpoint: string): Promise<T[]> {
    const results: T[] = [];
    const separator = endpoint.includes("?") ? "&" : "?";
    for (let page = 1; ; page++) {
      const response = await this.ghFetch<T[]>(`${endpoint}${separator}per_page=100&page=${page}`, { useEtag: true });
      if (response.status >= 400 || !response.data) {
        throw new HttpStatusError(response.status, response.errorMessage ?? endpoint);
      }
      results.push(...response.data);
      if (response.data.length < 100) return results;
    }
  }

  private async discoverOtherRepos(errors: string[]): Promise<void> {
    const [memberships, repos, personalPrs] = await Promise.allSettled([
      this.listPages<{ login: string }>("/user/orgs"),
      this.listPages<GhUserRepo>("/user/repos?affiliation=owner,organization_member,collaborator&sort=pushed&direction=desc"),
      this.currentUser
        ? this.ghFetch<GhSearchIssuesResp>(
            `/search/issues?q=${encodeURIComponent(`is:pr is:open archived:false author:${this.currentUser}`)}&per_page=30`,
            { useEtag: true }
          )
        : Promise.resolve(null),
    ]);
    if (memberships.status === "fulfilled") {
      this.organizations = memberships.value.map((org) => org.login);
    } else if (memberships.status === "rejected") {
      errors.push(`Organizations: ${memberships.reason}`);
    }
    if (repos.status === "rejected") {
      errors.push(`Repositories: ${repos.reason}`);
      return;
    }

    // Fine-grained tokens can return an empty membership list. Include organizations
    // whose repositories are accessible through the token.
    const orgsByKey = new Map(this.organizations.map((org) => [org.toLowerCase(), org]));
    for (const repo of repos.value) {
      if (repo.owner.type === "Organization") {
        const owner = repo.full_name.split("/")[0];
        orgsByKey.set(owner.toLowerCase(), owner);
      }
    }
    this.organizations = [...orgsByKey.values()].sort((a, b) => a.localeCompare(b));

    const authoredRepos = new Set<string>();
    if (personalPrs.status === "fulfilled") {
      for (const item of personalPrs.value?.data?.items ?? []) {
        const fullName = item.repository_url?.match(/^https:\/\/api\.github\.com\/repos\/([\w-]+\/[\w.-]+)$/)?.[1];
        if (fullName) authoredRepos.add(fullName.toLowerCase());
      }
    }
    const accessibleRepos = new Set(repos.value.map((repo) => repo.full_name.toLowerCase()));
    const missingAuthoredRepos = [...authoredRepos].filter((repo) => !accessibleRepos.has(repo));
    const extraRepoResults = await runWithConcurrency(missingAuthoredRepos, 5, (repo) =>
      this.ghFetch<GhUserRepo>(`/repos/${repo}`, { useEtag: true })
    );
    const repositories = [
      ...repos.value,
      ...extraRepoResults.flatMap((result) => result.data && result.status < 400 ? [result.data] : []),
    ];
    // GitHub redirects renamed repositories, so an old configured name would be tracked
    // next to the discovered current name. Switch such entries to the current name.
    const currentConfigured = await runWithConcurrency(this.configuredRepos, 5, async (repo) => {
      if (accessibleRepos.has(repo.fullName.toLowerCase())) return repo;
      const { status, data } = await this.ghFetch<GhUserRepo>(`/repos/${repo.fullName}`, { useEtag: true });
      if (status >= 400 || !data || data.full_name.toLowerCase() === repo.fullName.toLowerCase()) return repo;
      return {
        ...repo,
        name: repo.name === repo.fullName.split("/")[1] ? data.name : repo.name,
        fullName: data.full_name,
        group: classifyRepo(data.full_name),
      };
    });
    const configured = new Map(currentConfigured.map((repo) => [repo.fullName.toLowerCase(), repo]));
    const reposByKey = new Map(configured);
    const cutoff = Date.now() - OTHER_ACTIVE_WINDOW_MS;
    for (const repo of repositories) {
      const key = repo.full_name.toLowerCase();
      const pinned = configured.get(key);
      if (pinned) {
        reposByKey.set(key, { ...pinned, defaultBranch: repo.default_branch });
        continue;
      }
      if (repo.archived) continue;
      const recentlyPushed = repo.pushed_at && Date.parse(repo.pushed_at) >= cutoff;
      if (repo.owner.type !== "Organization" && !recentlyPushed && !authoredRepos.has(key)) continue;
      reposByKey.set(key, {
        name: repo.name,
        fullName: repo.full_name,
        defaultBranch: repo.default_branch,
        group: classifyRepo(repo.full_name),
        scope: "discovered",
        role: repo.description ?? "",
      });
    }
    this.configuredRepos = [...reposByKey.values()].filter((repo) => repo.scope === "configured");
    this.otherRepos = [...reposByKey.values()].filter((repo) => repo.scope === "discovered");
    this.repoByFullName = new Map([...reposByKey.values()].map((repo) => [repo.fullName, repo]));
  }

  private setEtagCache(key: string, entry: CacheEntry<unknown>) {
    this.etagCache.set(key, entry);
    if (this.etagCache.size > MAX_ETAG_CACHE) {
      const oldestKey = this.etagCache.keys().next().value;
      if (oldestKey) this.etagCache.delete(oldestKey);
    }
  }

  private recordObservedRunner(owner: string, name: string, labels: string[], lastSeenAt: string) {
    this.observedRunners.set(`${owner}/${name}`, { owner, name, labels, lastSeenAt });
    if (this.observedRunners.size > MAX_OBSERVED_RUNNERS) {
      const oldestKey = this.observedRunners.keys().next().value;
      if (oldestKey) this.observedRunners.delete(oldestKey);
    }
  }

  private async ghFetch<T>(
    apiPath: string,
    options: { method?: string; body?: object; useEtag?: boolean; retriedAuth?: boolean } = {}
  ): Promise<{ status: number; data: T | null; errorMessage?: string }> {
    if (!this.token) {
      const resolved = resolveGitHubToken();
      this.token = resolved.token;
      this.authSource = resolved.source;
      if (!this.token) {
        throw new Error("Missing GitHub token (gh auth token / GITHUB_TOKEN).");
      }
    }

    const url = `https://api.github.com${apiPath}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "CI-Control/0.1",
    };
    if (options.body) headers["Content-Type"] = "application/json";

    const cached = options.useEtag ? this.etagCache.get(apiPath) : undefined;
    if (cached?.etag) {
      headers["If-None-Match"] = cached.etag;
    }

    const res = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const rem = res.headers.get("x-ratelimit-remaining");
    const lim = res.headers.get("x-ratelimit-limit");
    const rst = res.headers.get("x-ratelimit-reset");
    // Search has a separate, much smaller quota. Its healthy remaining
    // count must not pause all repository polling after every discovery.
    const resource = res.headers.get("x-ratelimit-resource");
    if (rem && lim && rst && (!resource || resource === "core")) {
      const remaining = Number(rem);
      const resetMs = Number(rst) * 1000;
      this.rateLimit = {
        remaining,
        limit: Number(lim),
        resetAt: new Date(resetMs).toISOString(),
      };
      if (remaining < 200) {
        // Back off until reset (capped at 5 min for low-remaining stretch)
        this.backoffUntilMs = Math.max(
          this.backoffUntilMs,
          remaining === 0 ? resetMs : Date.now() + 60_000
        );
      }
    }

    const retryAfter = res.headers.get("retry-after");
    if (retryAfter) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        this.backoffUntilMs = Math.max(this.backoffUntilMs, Date.now() + secs * 1000);
      }
    }

    if (res.status === 401 && !options.retriedAuth) {
      const resolved = resolveGitHubToken();
      if (resolved.token && resolved.token !== this.token) {
        this.token = resolved.token;
        this.authSource = resolved.source;
        return this.ghFetch<T>(apiPath, { ...options, retriedAuth: true });
      }
    }

    if (res.status === 304 && cached) {
      cached.checkedAt = Date.now();
      return { status: 304, data: cached.data as T };
    }

    if (res.status === 204 || res.status === 201 || res.status === 202) {
      const text = await res.text();
      return { status: res.status, data: text ? (JSON.parse(text) as T) : null };
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { message?: string };
      return {
        status: res.status,
        data: cached ? (cached.data as T) : null,
        errorMessage: errBody.message || `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as T;
    if (options.useEtag) {
      this.setEtagCache(apiPath, {
        checkedAt: Date.now(),
        etag: res.headers.get("etag"),
        data,
      });
    }
    return { status: res.status, data };
  }

  poll(forceOrgRetry = false): Promise<DashboardSnapshot> {
    if (this.inFlightPoll) {
      this.pendingFollowUp = true;
      return this.inFlightPoll;
    }

    const run = this.executePoll(forceOrgRetry).finally(() => {
      this.inFlightPoll = null;
      if (this.pendingFollowUp) {
        this.pendingFollowUp = false;
        void this.poll(false);
      }
    });
    this.inFlightPoll = run;
    return run;
  }

  private async executePoll(forceOrgRetry: boolean): Promise<DashboardSnapshot> {
    this.snapshot = { ...this.snapshot, polling: true };

    try {
      const pollErrors: string[] = [];

      // 0. Resolve current authenticated GitHub user once
      if (!this.userFetched) {
        const userRes = await this.ghFetch<{ login: string }>("/user");
        if (userRes.data?.login) {
          this.currentUser = userRes.data.login;
          this.userFetched = true;
        } else if (userRes.status === 401) {
          pollErrors.push(`GitHub 401: ${userRes.errorMessage ?? "invalid or expired token"}`);
        }
      }

      const shouldPollOthers =
        forceOrgRetry || Date.now() - this.lastOtherPollAt >= OTHER_DISCOVERY_INTERVAL_MS;
      if (shouldPollOthers) {
        await this.discoverOtherRepos(pollErrors);
        this.lastOtherPollAt = Date.now();
      }

      const runnerResults = await runWithConcurrency(this.organizations, 3, async (owner) => {
        if (!forceOrgRetry && (this.deniedRunnerOrgs.get(owner) ?? 0) > Date.now()) {
          return { owner, status: 403, data: null };
        }
        const result = await this.ghFetch<{ runners: GhOrgRunner[] }>(
          `/orgs/${encodeURIComponent(owner)}/actions/runners?per_page=100`,
          { useEtag: true }
        );
        if (result.status === 403 || result.status === 404) {
          this.deniedRunnerOrgs.set(owner, Date.now() + 5 * 60_000);
        } else if (result.status < 400) {
          this.deniedRunnerOrgs.delete(owner);
        }
        return { owner, ...result };
      });

      const reposToPoll = shouldPollOthers
        ? [...this.configuredRepos, ...this.otherRepos]
        : this.configuredRepos;

      const polledResults = await runWithConcurrency(reposToPoll, 5, async (repo) => {
        const owner = repo.fullName.split("/")[0];
        const [runsRes, pullsRes] = await Promise.all([
          this.ghFetch<{ workflow_runs: GhRun[] }>(
            `/repos/${repo.fullName}/actions/runs?per_page=${RECENT_RUNS}`,
            { useEtag: true }
          ),
          this.ghFetch<GhPull[]>(
            `/repos/${repo.fullName}/pulls?state=open&per_page=30`,
            { useEtag: true }
          ),
        ]);

        if (runsRes.status >= 400 && runsRes.errorMessage) {
          if (!(repo.scope === "discovered" && runsRes.status === 404)) {
            pollErrors.push(`${repo.name} runs (${runsRes.status}): ${runsRes.errorMessage}`);
          }
        }
        if (pullsRes.status >= 400 && pullsRes.errorMessage) {
          if (!(repo.scope === "discovered" && pullsRes.status === 404)) {
            pollErrors.push(`${repo.name} PRs (${pullsRes.status}): ${pullsRes.errorMessage}`);
          }
        }

        const recent = runsRes.data?.workflow_runs ?? [];
        const pulls = pullsRes.data ?? [];
        // A busy repository can evict an entire PR (or part of its workflow
        // set) from the recent feed. Keep that feed intact for the history panels.
        const byId = new Map(recent.map(run => [run.id, run]));
        if (recent.length === RECENT_RUNS && runsRes.status < 400) {
          const covered = new Set(recent.map(run => run.head_sha));
          covered.delete(recent[recent.length - 1].head_sha);
          const missing = [...new Set(pulls.map(pr => pr.head.sha))].filter(sha => !covered.has(sha));
          await runWithConcurrency(missing, 2, async sha => {
            const path = `/repos/${repo.fullName}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`;
            const cached = this.etagCache.get(path) as CacheEntry<{ workflow_runs: GhRun[] }> | undefined;
            const reuse = cached && !forceOrgRetry && Date.now() - cached.checkedAt < OTHER_DISCOVERY_INTERVAL_MS
              && cached.data.workflow_runs.every(run => run.status === "completed");
            let extra = cached?.data.workflow_runs ?? [];
            try {
              if (!reuse && Date.now() >= this.backoffUntilMs) {
                const result = await this.ghFetch<{ workflow_runs: GhRun[] }>(path, { useEtag: true });
                if (result.status >= 400) throw new Error(result.errorMessage ?? `HTTP ${result.status}`);
                extra = result.data?.workflow_runs ?? [];
              }
            } catch (error) {
              pollErrors.push(`${repo.name} CI (${sha.slice(0, 7)}): ${error}`);
            }
            for (const run of extra) {
              if (run.head_sha === sha && !byId.has(run.id)) byId.set(run.id, run);
            }
          });
        }
        const runs = [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);

        const prByNumber = new Map<number, PrContext>();
        const prByHeadSha = new Map<string, PrContext>();
        const prByHeadRef = new Map<string, PrContext>();
        for (const pr of pulls) {
          const ctx: PrContext = {
            number: pr.number,
            title: pr.title,
            url: pr.html_url,
            author: pr.user?.login ?? "unknown",
            authorAvatar: pr.user?.avatar_url,
            draft: pr.draft,
            headRef: pr.head.ref,
            baseRef: pr.base.ref,
            previewUrl: previewUrl(repo.fullName, pr.number),
          };
          prByNumber.set(pr.number, ctx);
          prByHeadSha.set(pr.head.sha, ctx);
          prByHeadRef.set(pr.head.ref, ctx);
        }

        const resolvePr = (run: GhRun): PrContext | null => {
          const refNum = run.pull_requests?.[0]?.number;
          if (refNum && prByNumber.has(refNum)) {
            return prByNumber.get(refNum)!;
          }
          if (run.head_sha && prByHeadSha.has(run.head_sha)) {
            return prByHeadSha.get(run.head_sha)!;
          }
          if (
            run.head_branch &&
            run.head_branch !== "master" &&
            run.head_branch !== "main" &&
            prByHeadRef.has(run.head_branch)
          ) {
            return prByHeadRef.get(run.head_branch)!;
          }
          if (refNum) {
            return {
              number: refNum,
              title: run.display_title || `PR #${refNum}`,
              url: `https://github.com/${repo.fullName}/pull/${refNum}`,
              author: run.actor?.login ?? "unknown",
              authorAvatar: run.actor?.avatar_url,
              draft: false,
              headRef: run.head_branch,
              baseRef: run.pull_requests?.[0]?.base?.ref ?? "master",
              previewUrl: previewUrl(repo.fullName, refNum),
            };
          }
          return null;
        };

        // Identify latest run per (workflow_id, head_branch) to detect superseded failures
        const latestByWfBranch = new Map<string, GhRun>();
        for (const run of runs) {
          const key = `${run.workflow_id}:${run.head_branch}`;
          const prev = latestByWfBranch.get(key);
          if (!prev || new Date(run.created_at).getTime() > new Date(prev.created_at).getTime()) {
            latestByWfBranch.set(key, run);
          }
        }

        // Fetch jobs for active runs + recent failed runs + recent success runs (cached permanently for perf baselines)
        const activeRuns = runs.filter((r) => ACTIVE_STATUSES.has(r.status));
        const failedRunsRaw = recent
          .filter((r) => r.status === "completed" && r.conclusion && FAILURE_CONCLUSIONS.has(r.conclusion))
          .slice(0, 6);
        const successRunsRaw = recent
          .filter((r) => r.status === "completed" && r.conclusion === "success")
          .slice(0, 4);

        const runsNeedingJobs = new Map<number, GhRun>();
        for (const r of activeRuns) runsNeedingJobs.set(r.id, r);
        for (const r of failedRunsRaw) runsNeedingJobs.set(r.id, r);
        for (const r of successRunsRaw) runsNeedingJobs.set(r.id, r);

        const jobsByRunId = new Map<number, GhJob[]>();
        await runWithConcurrency(Array.from(runsNeedingJobs.values()), 4, async (run) => {
          const cacheKey = `${repo.name}:${run.id}:${run.run_attempt}`;
          if (run.status === "completed" && this.completedJobsCache.has(cacheKey)) {
            jobsByRunId.set(run.id, this.completedJobsCache.get(cacheKey)!);
            return;
          }
          const jobsRes = await this.ghFetch<{ jobs: GhJob[] }>(
            `/repos/${repo.fullName}/actions/runs/${run.id}/jobs?per_page=100`,
            { useEtag: true }
          );
          const jobs = jobsRes.data?.jobs ?? [];
          jobsByRunId.set(run.id, jobs);
          if (run.status === "completed" && jobs.length > 0) {
            this.completedJobsCache.set(cacheKey, jobs);
            if (this.completedJobsCache.size > 400) {
              const firstKey = this.completedJobsCache.keys().next().value;
              if (firstKey) this.completedJobsCache.delete(firstKey);
            }
          }
        });

        // Record completed jobs + step timings into MetricsStore for p50/p90 & cache-miss detection
        const completedMetrics: StoredJobMetric[] = [];
        for (const run of runsNeedingJobs.values()) {
          const jobs = jobsByRunId.get(run.id) ?? [];
          const prNum = resolvePr(run)?.number;
          for (const j of jobs) {
            if (j.status !== "completed" || !j.started_at || !j.completed_at) continue;
            const startedMs = new Date(j.started_at).getTime();
            const completedMs = new Date(j.completed_at).getTime();
            const createdMs = new Date(j.created_at || run.created_at).getTime();
            const durationMs = completedMs - startedMs;
            const queueWaitMs = Math.max(0, startedMs - createdMs);
            if (durationMs <= 0) continue;
            const stepMetrics = (j.steps ?? [])
              .filter((s) => s.started_at && s.completed_at)
              .map((s) => ({
                name: s.name,
                durationMs: Math.max(
                  0,
                  new Date(s.completed_at!).getTime() - new Date(s.started_at!).getTime()
                ),
              }))
              .filter((s) => s.durationMs > 0);
            completedMetrics.push({
              id: j.id,
              runId: run.id,
              repo: repo.fullName,
              workflowName: run.name,
              jobName: j.name,
              runnerName: j.runner_name,
              conclusion: j.conclusion ?? "unknown",
              queueWaitMs,
              durationMs,
              completedAt: j.completed_at,
              htmlUrl: j.html_url,
              prNumber: prNum,
              steps: stepMetrics,
            });
          }
        }
        if (completedMetrics.length > 0) {
          this.metrics.recordJobs(completedMetrics);
        }

        const activeJobs: JobItem[] = [];
        const queuedJobs: JobItem[] = [];
        const nowIso = new Date().toISOString();

        for (const run of activeRuns) {
          const jobs = jobsByRunId.get(run.id) ?? [];
          const pr = resolvePr(run);

          if (jobs.length === 0) {
            const synthetic: JobItem = {
              id: run.id,
              runId: run.id,
              runNumber: run.run_number,
              runAttempt: run.run_attempt,
              repo: repo.name,
              repoFullName: repo.fullName,
              repoGroup: repo.group,
              scope: repo.scope,
              workflowName: run.name,
              jobName: run.name,
              status: run.status,
              conclusion: run.conclusion,
              htmlUrl: run.html_url,
              runUrl: run.html_url,
              createdAt: run.created_at,
              startedAt: run.run_started_at ?? null,
              completedAt: null,
              runnerName: null,
              runnerGroupName: null,
              labels: [],
              currentStep: null,
              failedStep: null,
              completedSteps: 0,
              totalSteps: 0,
              estimatedDurationMs: null,
              headBranch: run.head_branch,
              headSha: run.head_sha.slice(0, 7),
              event: run.event,
              actor: run.actor?.login ?? "unknown",
              actorAvatar: run.actor?.avatar_url,
              commitTitle: firstLine(run.head_commit?.message) || run.display_title,
              pr,
            };
            if (run.status === "in_progress") activeJobs.push(synthetic);
            else queuedJobs.push(synthetic);
            continue;
          }

          for (const job of jobs) {
            if (job.runner_name) {
              this.recordObservedRunner(owner, job.runner_name, job.labels ?? [], job.started_at ?? nowIso);
            }
            if (job.status === "completed") continue;

            const steps = job.steps ?? [];
            const inProgStep = steps.find((s) => s.status === "in_progress");
            const failedStep = steps.find((s) => s.conclusion === "failure");
            const completedSteps = steps.filter((s) => s.status === "completed").length;
            const jobP50 = this.metrics.getJobP50(repo.fullName, job.name, job.runner_name);
            const elapsedMs = job.started_at
              ? Math.max(0, Date.now() - new Date(job.started_at).getTime())
              : 0;
            const stepElapsedMs = inProgStep?.started_at
              ? Math.max(0, Date.now() - new Date(inProgStep.started_at).getTime())
              : null;
            const slowWarning =
              job.status === "in_progress"
                ? this.metrics.getLiveSlowWarning(
                    repo.fullName,
                    job.name,
                    job.runner_name,
                    elapsedMs,
                    inProgStep?.name ?? null,
                    stepElapsedMs
                  )
                : null;

            const item: JobItem = {
              id: job.id,
              runId: run.id,
              runNumber: run.run_number,
              runAttempt: job.run_attempt ?? run.run_attempt,
              repo: repo.name,
              repoFullName: repo.fullName,
              repoGroup: repo.group,
              scope: repo.scope,
              workflowName: run.name,
              jobName: job.name,
              status: job.status,
              conclusion: job.conclusion,
              htmlUrl: job.html_url,
              runUrl: run.html_url,
              createdAt: job.created_at || run.created_at,
              startedAt: job.started_at,
              completedAt: job.completed_at,
              runnerName: job.runner_name,
              runnerGroupName: job.runner_group_name,
              labels: job.labels ?? [],
              currentStep: inProgStep?.name ?? null,
              failedStep: failedStep?.name ?? null,
              completedSteps,
              totalSteps: steps.length,
              estimatedDurationMs: jobP50,
              slowWarning,
              headBranch: run.head_branch,
              headSha: run.head_sha.slice(0, 7),
              event: run.event,
              actor: run.actor?.login ?? "unknown",
              actorAvatar: run.actor?.avatar_url,
              commitTitle: firstLine(run.head_commit?.message) || run.display_title,
              pr,
            };

            if (job.status === "in_progress") {
              activeJobs.push(item);
            } else {
              queuedJobs.push(item);
            }
          }
        }

        const failedRuns: FailedRunItem[] = failedRunsRaw.map((run) => {
          const jobs = jobsByRunId.get(run.id) ?? [];
          for (const j of jobs) {
            if (j.runner_name) {
              this.recordObservedRunner(
                owner,
                j.runner_name,
                j.labels ?? [],
                j.completed_at ?? j.started_at ?? run.updated_at
              );
            }
          }
          const failedJobs: FailedJobRef[] = jobs
            .filter((j) => j.conclusion && FAILURE_CONCLUSIONS.has(j.conclusion))
            .map((j) => ({
              id: j.id,
              name: j.name,
              conclusion: j.conclusion,
              failedStep: j.steps?.find((s) => s.conclusion === "failure")?.name ?? null,
              htmlUrl: j.html_url,
              runnerName: j.runner_name,
            }));

          // Any run that is not the latest for its (workflow_id, head_branch) is superseded
          const latest = latestByWfBranch.get(`${run.workflow_id}:${run.head_branch}`);
          const isSuperseded = Boolean(latest && latest.id !== run.id);

          return {
            id: run.id,
            runNumber: run.run_number,
            runAttempt: run.run_attempt,
            repo: repo.name,
            repoFullName: repo.fullName,
            repoGroup: repo.group,
            scope: repo.scope,
            workflowName: run.name,
            displayTitle: run.display_title,
            conclusion: run.conclusion ?? "failure",
            htmlUrl: run.html_url,
            createdAt: run.created_at,
            updatedAt: run.updated_at,
            headBranch: run.head_branch,
            headSha: run.head_sha.slice(0, 7),
            event: run.event,
            actor: run.actor?.login ?? "unknown",
            actorAvatar: run.actor?.avatar_url,
            pr: resolvePr(run),
            failedJobs,
            isSuperseded,
            newerRun: isSuperseded && latest ? {
              url: latest.html_url, status: latest.status, conclusion: latest.conclusion,
            } : undefined,
          };
        });

        // Aggregate the latest run of each workflow on the repository default branch.
        const masterRuns = runs.filter(
          (r) => repo.defaultBranch
            ? r.head_branch === repo.defaultBranch
            : r.head_branch === "master" || r.head_branch === "main"
        );
        const latestMasterByWf = new Map<number, GhRun>();
        for (const r of masterRuns) {
          const prev = latestMasterByWf.get(r.workflow_id);
          if (!prev || new Date(r.created_at).getTime() > new Date(prev.created_at).getTime()) {
            latestMasterByWf.set(r.workflow_id, r);
          }
        }
        const latestMasterList = Array.from(latestMasterByWf.values());
        let masterStatus: RepoSummary["masterStatus"] = "unknown";
        if (latestMasterList.length > 0) {
          if (
            latestMasterList.some(
              (r) => r.status === "completed" && r.conclusion && FAILURE_CONCLUSIONS.has(r.conclusion)
            )
          ) {
            masterStatus = "failure";
          } else if (latestMasterList.some((r) => r.status === "in_progress")) {
            masterStatus = "in_progress";
          } else if (latestMasterList.some((r) => ACTIVE_STATUSES.has(r.status))) {
            masterStatus = "queued";
          } else if (latestMasterList.some((r) => r.conclusion === "success")) {
            masterStatus = "success";
          }
        }

        // Build Open PR items with live CI rollup
        const openPrs: OpenPrItem[] = pulls.map((pr) => {
          // A branch and PR number survive new pushes. Only the current
          // revision can supply a passing check or a rerun action.
          const matchingRuns = runs.filter(r => r.head_sha === pr.head.sha);
          const latestPerWf = new Map<number, GhRun>();
          for (const r of matchingRuns) {
            const prev = latestPerWf.get(r.workflow_id);
            if (!prev || new Date(r.created_at).getTime() > new Date(prev.created_at).getTime()) {
              latestPerWf.set(r.workflow_id, r);
            }
          }
          const latestList = Array.from(latestPerWf.values());
          const currentRuns = new Set(latestList.map(run => run.id));
          const prRunningJobs = activeJobs.filter(j => currentRuns.has(j.runId)).length;
          const prQueuedJobs = queuedJobs.filter(j => currentRuns.has(j.runId)).length;
          const prFailedRuns = latestList
            .filter((r) => r.status === "completed" && r.conclusion && FAILURE_CONCLUSIONS.has(r.conclusion))
            .map((r) => ({ id: r.id, workflowName: r.name, htmlUrl: r.html_url }));
          const prApprovalRuns = latestList
            .filter((r) => r.status === "action_required" || r.conclusion === "action_required")
            .map((r) => ({ id: r.id, workflowName: r.name, htmlUrl: r.html_url }));
          const passedWorkflows = latestList.filter(
            (r) => r.status === "completed" && r.conclusion === "success"
          ).length;

          let ciStatus: OpenPrItem["ciStatus"] = "none";
          if (prFailedRuns.length > 0) ciStatus = "failing";
          else if (prApprovalRuns.length > 0) ciStatus = "approval";
          else if (prRunningJobs > 0 || latestList.some((r) => r.status === "in_progress"))
            ciStatus = "running";
          else if (prQueuedJobs > 0 || latestList.some((r) => ACTIVE_STATUSES.has(r.status)))
            ciStatus = "queued";
          else if (passedWorkflows > 0) ciStatus = "passing";

          return {
            repo: repo.name,
            repoFullName: repo.fullName,
            repoGroup: repo.group,
            scope: repo.scope,
            number: pr.number,
            title: pr.title,
            url: pr.html_url,
            author: pr.user?.login ?? "unknown",
            authorAvatar: pr.user?.avatar_url,
            draft: pr.draft,
            headRef: pr.head.ref,
            baseRef: pr.base.ref,
            createdAt: pr.created_at,
            updatedAt: pr.updated_at,
            labels: (pr.labels ?? []).map((l) => ({ name: l.name, color: l.color })),
            previewUrl: previewUrl(repo.fullName, pr.number),
            ciStatus,
            runningJobs: prRunningJobs,
            queuedJobs: prQueuedJobs,
            failedRuns: prFailedRuns,
            approvalRuns: prApprovalRuns,
            passedWorkflows,
            totalWorkflows: latestList.length,
          };
        });

        const summary: RepoSummary = {
          name: repo.name,
          fullName: repo.fullName,
          group: repo.group,
          scope: repo.scope,
          role: repo.role,
          masterStatus,
          runningJobs: activeJobs.length,
          queuedJobs: queuedJobs.length,
          activeFailures: failedRuns.filter((f) => !f.isSuperseded).length,
          openPrs: pulls.length,
          lastRunAt: runs[0]?.updated_at ?? null,
          htmlUrl: `https://github.com/${repo.fullName}`,
        };

        return { activeJobs, queuedJobs, failedRuns, openPrs, summary };
      });

      if (shouldPollOthers) {
        this.otherRepoResults.clear();
        for (const r of polledResults) {
          if (r.summary.scope === "discovered") {
            this.otherRepoResults.set(r.summary.fullName, r);
          }
        }
      }

      const perRepoResults: PerRepoPollResult[] = shouldPollOthers
        ? polledResults
        : [...polledResults, ...Array.from(this.otherRepoResults.values())];

      const allActiveJobs = perRepoResults
        .flatMap((r) => r.activeJobs)
        .sort(
          (a, b) =>
            new Date(a.startedAt ?? a.createdAt).getTime() -
            new Date(b.startedAt ?? b.createdAt).getTime()
        );

      const allQueuedJobs = perRepoResults
        .flatMap((r) => r.queuedJobs)
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

      const allFailedRuns = perRepoResults
        .flatMap((r) => r.failedRuns)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

      const allOpenPrs = perRepoResults
        .flatMap((r) => r.openPrs)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

      const allRepos = perRepoResults.map((r) => r.summary);

      // Build runners list
      const activeByRunner = new Map<string, JobItem>();
      for (const job of allActiveJobs) {
        if (job.runnerName) activeByRunner.set(`${job.repoFullName.split("/")[0]}/${job.runnerName}`, job);
      }

      const runners: RunnerInfo[] = [];
      const registered = new Set<string>();
      for (const { owner, status, data } of runnerResults) {
        if (status >= 400) continue;
        for (const r of data?.runners ?? []) {
          const key = `${owner}/${r.name}`;
          registered.add(key);
          const active = activeByRunner.get(key);
          runners.push({
            id: `${owner}:${r.id}`,
            owner,
            name: r.name,
            os: r.os,
            status: r.status,
            busy: r.busy || Boolean(active),
            labels: r.labels.map((l) => l.name),
            source: "org_api",
            activeJob: active
              ? {
                  id: active.id,
                  repo: active.repo,
                  workflowName: active.workflowName,
                  jobName: active.jobName,
                  prNumber: active.pr?.number,
                  startedAt: active.startedAt,
                  htmlUrl: active.htmlUrl,
                }
              : null,
          });
        }
      }
      for (const [key, obs] of this.observedRunners) {
        if (registered.has(key)) continue;
        const active = activeByRunner.get(key);
        runners.push({
          id: `inferred:${key}`,
          owner: obs.owner,
          name: obs.name,
          os: obs.labels.includes("macOS")
            ? "macOS"
            : obs.labels.includes("Windows")
              ? "Windows"
              : "Linux",
          status: "inferred",
          busy: Boolean(active),
          labels: obs.labels,
          source: "inferred",
          lastSeenAt: obs.lastSeenAt,
          activeJob: active
            ? {
                id: active.id,
                repo: active.repo,
                workflowName: active.workflowName,
                jobName: active.jobName,
                prNumber: active.pr?.number,
                startedAt: active.startedAt,
                htmlUrl: active.htmlUrl,
              }
            : null,
        });
      }

      runners.sort((a, b) => {
        if (a.busy !== b.busy) return a.busy ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      const lastError =
        pollErrors.length > 0
          ? `GitHub API errors (${pollErrors.length}): ${pollErrors.slice(0, 2).join(" | ")}`
          : this.rateLimit && this.rateLimit.remaining < 200
            ? `Low GitHub API quota (${this.rateLimit.remaining}/${this.rateLimit.limit}) — polling slowed until ${new Date(this.rateLimit.resetAt).toLocaleTimeString()}.`
            : null;

      this.snapshot = {
        organizations: this.organizations,
        currentUser: this.currentUser,
        updatedAt: new Date().toISOString(),
        pollIntervalMs: this.pollIntervalMs,
        polling: false,
        authSource: this.authSource,
        orgRunnersAccess: runnerResults.some((result) => result.status < 400)
          ? "ok"
          : runnerResults.some((result) => result.status === 403 || result.status === 404)
            ? "forbidden"
            : "error",
        rateLimit: this.rateLimit,
        lastError,
        perfAlertCount: this.metrics.getSummary().alerts.length,
        activeJobs: allActiveJobs,
        queuedJobs: allQueuedJobs,
        failedRuns: allFailedRuns,
        openPrs: allOpenPrs,
        runners,
        repos: allRepos,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.snapshot = {
        ...this.snapshot,
        polling: false,
        lastError: msg,
      };
    } finally {
      // Retain changes confirmed by GitHub after this poll may have fetched an older PR list.
      for (const pr of this.prsReadiedDuringPoll.splice(0)) {
        this.clearPrDraft(pr.repoFullName, pr.number);
      }
      this.emit();
    }

    return this.snapshot;
  }

  async markPrReadyForReview(repoName: string, prNumber: number): Promise<void> {
    const repo = this.resolveTrackedRepo(repoName);
    const pr = await this.ghFetch<{ node_id: string; draft: boolean; state: string }>(
      `/repos/${repo.fullName}/pulls/${prNumber}`
    );
    if (pr.status >= 400) {
      throw new HttpStatusError(pr.status, pr.errorMessage ?? `HTTP ${pr.status}`);
    }
    if (!pr.data?.node_id) throw new HttpStatusError(502, "GitHub returned no PR.");
    if (pr.data.state !== "open") throw new HttpStatusError(409, "This PR is already closed.");

    if (pr.data.draft) {
      const result = await this.ghFetch<GhReadyForReviewResponse>("/graphql", {
        method: "POST",
        body: {
          query: `mutation MarkReadyForReview($prId: ID!) {
            markPullRequestReadyForReview(input: { pullRequestId: $prId }) {
              pullRequest { isDraft state }
            }
          }`,
          variables: { prId: pr.data.node_id },
        },
      });
      if (result.status >= 400) {
        throw new HttpStatusError(result.status, result.errorMessage ?? `HTTP ${result.status}`);
      }
      const error = result.data?.errors?.[0];
      if (error) throw new HttpStatusError(error.type === "FORBIDDEN" ? 403 : 422, error.message);
      const updated = result.data?.data?.markPullRequestReadyForReview?.pullRequest;
      if (updated?.isDraft !== false || updated.state !== "OPEN") {
        throw new HttpStatusError(502, "GitHub did not confirm the PR is ready for review.");
      }
    }

    if (this.inFlightPoll) {
      this.prsReadiedDuringPoll.push({ repoFullName: repo.fullName, number: prNumber });
    }
    this.clearPrDraft(repo.fullName, prNumber);
    this.emit();
  }

  private clearPrDraft(repoFullName: string, number: number) {
    const clearDraft = (pr: OpenPrItem) =>
      pr.repoFullName === repoFullName && pr.number === number && pr.draft
        ? { ...pr, draft: false }
        : pr;
    this.snapshot = { ...this.snapshot, openPrs: this.snapshot.openPrs.map(clearDraft) };
    const discovered = this.otherRepoResults.get(repoFullName);
    if (discovered) discovered.openPrs = discovered.openPrs.map(clearDraft);
  }

  async rerunFailedJobs(repoName: string, runId: number): Promise<void> {
    const repo = this.resolveTrackedRepo(repoName);
    const res = await this.ghFetch(
      `/repos/${repo.fullName}/actions/runs/${runId}/rerun-failed-jobs`,
      { method: "POST" }
    );
    if (res.status >= 400) {
      throw new HttpStatusError(
        res.status,
        `rerun-failed-jobs: ${res.errorMessage ?? `HTTP ${res.status}`}`
      );
    }
    this.invalidateRepoCache(repo.fullName);
    setTimeout(() => void this.poll(false), 1200);
  }

  async rerunAllJobs(repoName: string, runId: number): Promise<void> {
    const repo = this.resolveTrackedRepo(repoName);
    const res = await this.ghFetch(`/repos/${repo.fullName}/actions/runs/${runId}/rerun`, {
      method: "POST",
    });
    if (res.status >= 400) {
      throw new HttpStatusError(res.status, `rerun: ${res.errorMessage ?? `HTTP ${res.status}`}`);
    }
    this.invalidateRepoCache(repo.fullName);
    setTimeout(() => void this.poll(false), 1200);
  }

  async cancelRun(repoName: string, runId: number): Promise<void> {
    const repo = this.resolveTrackedRepo(repoName);
    const res = await this.ghFetch(`/repos/${repo.fullName}/actions/runs/${runId}/cancel`, {
      method: "POST",
    });
    if (res.status >= 400) {
      throw new HttpStatusError(res.status, `cancel: ${res.errorMessage ?? `HTTP ${res.status}`}`);
    }
    this.invalidateRepoCache(repo.fullName);
    setTimeout(() => void this.poll(false), 1200);
  }

  async approveRun(repoName: string, runId: number): Promise<void> {
    const repo = this.resolveTrackedRepo(repoName);
    const res = await this.ghFetch(`/repos/${repo.fullName}/actions/runs/${runId}/approve`, {
      method: "POST",
    });
    if (res.status >= 400) {
      throw new HttpStatusError(res.status, `approve: ${res.errorMessage ?? `HTTP ${res.status}`}`);
    }
    this.invalidateRepoCache(repo.fullName);
    setTimeout(() => void this.poll(false), 1200);
  }

  async fetchJobLogs(repoName: string, jobId: number, tailLines = 250): Promise<string> {
    const repo = this.resolveTrackedRepo(repoName);
    if (!this.token) {
      const resolved = resolveGitHubToken();
      this.token = resolved.token;
      this.authSource = resolved.source;
      if (!this.token) throw new HttpStatusError(401, "Missing GitHub token.");
    }
    const url = `https://api.github.com/repos/${repo.fullName}/actions/jobs/${jobId}/logs`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "CI-Control/0.1",
      },
      redirect: "follow",
    });

    if (!res.ok) {
      throw new HttpStatusError(
        res.status,
        res.status === 404
          ? "Logs become available after the job finishes."
          : `Could not fetch logs (HTTP ${res.status}).`
      );
    }

    // Stream and keep only the last MAX_LOG_BYTES to avoid loading huge logs into memory
    const reader = res.body?.getReader();
    let tailBuf = Buffer.alloc(0);
    let truncatedBytes = false;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        tailBuf = Buffer.concat([tailBuf, Buffer.from(value)]);
        if (tailBuf.length > MAX_LOG_BYTES) {
          tailBuf = tailBuf.subarray(tailBuf.length - MAX_LOG_BYTES);
          truncatedBytes = true;
        }
      }
    } else {
      tailBuf = Buffer.from(await res.arrayBuffer());
    }

    const raw = stripAnsi(tailBuf.toString("utf8"));
    const lines = raw.split(/\r?\n/);
    if (lines.length <= tailLines) {
      return truncatedBytes ? `... (truncated large log) ...\n${raw}` : raw;
    }
    return (
      `... (truncated log — last lines: ${tailLines}) ...\n` +
      lines.slice(-tailLines).join("\n")
    );
  }

  private invalidateRepoCache(fullName: string) {
    const prefix = `/repos/${fullName}/actions/`;
    for (const key of this.etagCache.keys()) {
      if (key.startsWith(prefix)) {
        this.etagCache.delete(key);
      }
    }
  }
}
