export type RepoGroup = "app" | "engines" | "ecosystem" | "personal";
export type RepoScope = "configured" | "discovered";

export interface RepoConfig {
  name: string;
  fullName: string;
  group: RepoGroup;
  scope: RepoScope;
  defaultBranch?: string;
  role: string;
}

export interface PrContext {
  number: number;
  title: string;
  url: string;
  author: string;
  authorAvatar?: string;
  draft: boolean;
  headRef: string;
  baseRef: string;
  previewUrl?: string;
}

export interface JobItem {
  id: number;
  runId: number;
  runNumber: number;
  runAttempt: number;
  repo: string;
  repoFullName: string;
  repoGroup: RepoGroup;
  scope: RepoScope;
  workflowName: string;
  jobName: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  runUrl: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  runnerName: string | null;
  runnerGroupName: string | null;
  labels: string[];
  currentStep: string | null;
  failedStep: string | null;
  completedSteps: number;
  totalSteps: number;
  estimatedDurationMs: number | null;
  slowWarning?: {
    ratio: number;
    p50Ms: number;
    slowStepName?: string;
  } | null;
  headBranch: string;
  headSha: string;
  event: string;
  actor: string;
  actorAvatar?: string;
  commitTitle: string;
  pr: PrContext | null;
}

export interface FailedJobRef {
  id: number;
  name: string;
  conclusion: string | null;
  failedStep: string | null;
  htmlUrl: string;
  runnerName: string | null;
}

export interface FailedRunItem {
  id: number;
  runNumber: number;
  runAttempt: number;
  repo: string;
  repoFullName: string;
  repoGroup: RepoGroup;
  scope: RepoScope;
  workflowName: string;
  displayTitle: string;
  conclusion: string;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  headBranch: string;
  headSha: string;
  event: string;
  actor: string;
  actorAvatar?: string;
  pr: PrContext | null;
  failedJobs: FailedJobRef[];
  isSuperseded: boolean;
  newerRun?: { url: string; status: string; conclusion: string | null };
}

export interface RunnerInfo {
  owner: string;
  id: string;
  name: string;
  os: string;
  status: "online" | "offline" | "inferred";
  busy: boolean;
  labels: string[];
  source: "org_api" | "inferred";
  activeJob: {
    id: number;
    repo: string;
    workflowName: string;
    jobName: string;
    prNumber?: number;
    startedAt: string | null;
    htmlUrl: string;
  } | null;
  lastSeenAt?: string;
}

export interface RepoSummary {
  name: string;
  fullName: string;
  group: RepoGroup;
  scope: RepoScope;
  role: string;
  masterStatus: "success" | "failure" | "in_progress" | "queued" | "unknown";
  runningJobs: number;
  queuedJobs: number;
  activeFailures: number;
  openPrs: number;
  lastRunAt: string | null;
  htmlUrl: string;
}

export interface PrLabel {
  name: string;
  color: string;
}

export interface OpenPrItem {
  repo: string;
  repoFullName: string;
  repoGroup: RepoGroup;
  scope: RepoScope;
  number: number;
  title: string;
  url: string;
  author: string;
  authorAvatar?: string;
  draft: boolean;
  headRef: string;
  baseRef: string;
  createdAt: string;
  updatedAt: string;
  labels: PrLabel[];
  previewUrl?: string;
  ciStatus: "running" | "queued" | "failing" | "approval" | "passing" | "none";
  runningJobs: number;
  queuedJobs: number;
  failedRuns: Array<{
    id: number;
    workflowName: string;
    htmlUrl: string;
  }>;
  approvalRuns: Array<{
    id: number;
    workflowName: string;
    htmlUrl: string;
  }>;
  passedWorkflows: number;
  totalWorkflows: number;
}

export interface RateLimitInfo {
  remaining: number;
  limit: number;
  resetAt: string;
}

export interface LocalRunnerContainer {
  id: string;
  name: string;
  state: string;
  status: string;
  /** Name registered in GitHub Actions. */
  runnerName: string;
  /** Finishes its current job, then stops. */
  draining: boolean;
  cpuPercent?: number;
  memUsedMiB?: number;
  memLimitMiB?: number;
}

export interface AutoDrainState {
  enabled: boolean;
  maxRunners: number;
  idleMinutes: number;
  idleSince: string | null;
  shutdownInSec: number | null;
  lastAction: string | null;
}

export interface LocalRunnersState {
  capacity: number;
  organization: string | null;
  dockerAvailable: boolean;
  dockerOffline?: boolean;
  runningCount: number;
  /** Selected number: the upper limit when Auto is on, the wanted count otherwise. */
  targetCount: number;
  containers: LocalRunnerContainer[];
  labels: string;
  fatEnabled: boolean;
  totalCpuPercent: number | null;
  totalMemUsedMiB: number | null;
  totalMemLimitMiB: number | null;
  autoDrain: AutoDrainState;
  error?: string;
}

export interface StepMetric {
  name: string;
  durationMs: number;
}

export interface CacheMissAlert {
  jobId: number;
  repo: string;
  workflowName: string;
  jobName: string;
  runnerName: string | null;
  runnerPool: string;
  htmlUrl: string;
  prNumber?: number;
  completedAt: string;
  durationMs: number;
  p50DurationMs: number;
  ratio: number;
  slowStep: {
    name: string;
    durationMs: number;
    p50Ms: number;
    deltaMs: number;
  } | null;
  recentSlow: number;
  recentTotal: number;
  trendMs: number[];
  kind: "cache_miss" | "regression";
}

export interface PipelinePerfSummary {
  repo: string;
  jobName: string;
  sampleCount: number;
  p50Ms: number;
  p90Ms: number;
  latestMs: number;
  latestUrl: string;
  avgQueueWaitMs: number;
  trendMs: number[];
  ratioToP50: number;
}

export interface RunnerPerfSummary {
  runnerName: string;
  jobCount: number;
  avgRatioToP50: number;
  avgDurationMs: number;
}

export interface PerfRadarSummary {
  totalSamples: number;
  alerts: CacheMissAlert[];
  pipelines: PipelinePerfSummary[];
  runners: RunnerPerfSummary[];
  avgQueueWaitMs: number;
  avgRunDurationMs: number;
}

export interface DashboardSnapshot {
  access?: { actions: boolean; runners: boolean; demo?: boolean };
  aliases?: Record<string, string>;
  runnerPools?: Record<string, string>;
  organizations: string[];
  currentUser: string | null;
  updatedAt: string;
  pollIntervalMs: number;
  polling: boolean;
  authSource: "env" | "gh_cli" | "none";
  orgRunnersAccess: "ok" | "forbidden" | "error";
  rateLimit: RateLimitInfo | null;
  lastError: string | null;
  perfAlertCount: number;
  activeJobs: JobItem[];
  queuedJobs: JobItem[];
  failedRuns: FailedRunItem[];
  openPrs: OpenPrItem[];
  runners: RunnerInfo[];
  repos: RepoSummary[];
}
