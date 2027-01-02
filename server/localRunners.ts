import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AutoDrainState,
  DashboardSnapshot,
  LocalRunnerContainer,
  LocalRunnersState,
} from "../shared/types.js";
import { APP_ROOT, PROJECT_ROOT } from "./env.js";
import { resolveGitHubToken } from "./github.js";

const execFileAsync = promisify(execFile);
const COMPOSE_FILE = path.join(APP_ROOT, "docker-compose.runners.yml");
const SETTINGS_FILE = path.join(PROJECT_ROOT, "data", "runner-settings.json");
export const MAX_LOCAL_RUNNERS = 12;
const AUTO_SCALE_COOLDOWN_MS = 20_000;

interface PersistedRunnerSettings {
  capacity: number;
  managedSlots: number;
  fatEnabled: boolean;
  autoDrainEnabled: boolean;
  autoDrainMaxRunners: number;
  autoDrainIdleMinutes: number;
  /** Set while a manual scale-down waits for busy runners to finish. */
  drainTarget: number | null;
}

function clampCount(count: number): number {
  return Math.max(0, Math.min(MAX_LOCAL_RUNNERS, Math.floor(count)));
}

function loadPersistedSettings(): PersistedRunnerSettings {
  const defaultFat = (process.env.RUNNER_LABELS ?? "")
    .split(",")
    .map((s) => s.trim())
    .includes("fat-operation");
  const defaults: PersistedRunnerSettings = {
    capacity: 5,
    managedSlots: 5,
    fatEnabled: defaultFat,
    autoDrainEnabled: false,
    autoDrainMaxRunners: 5,
    autoDrainIdleMinutes: 5,
    drainTarget: null,
  };
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return defaults;
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) as Partial<PersistedRunnerSettings>;
    const capacity = Number.isInteger(raw.capacity) ? Math.max(1, clampCount(raw.capacity!)) : defaults.capacity;
    return {
      capacity,
      managedSlots: Math.max(5, capacity, Number.isInteger(raw.managedSlots) ? clampCount(raw.managedSlots!) : 0),
      fatEnabled: typeof raw.fatEnabled === "boolean" ? raw.fatEnabled : defaults.fatEnabled,
      autoDrainEnabled:
        typeof raw.autoDrainEnabled === "boolean" ? raw.autoDrainEnabled : defaults.autoDrainEnabled,
      autoDrainMaxRunners:
        typeof raw.autoDrainMaxRunners === "number" && Number.isFinite(raw.autoDrainMaxRunners)
          ? Math.max(1, Math.min(capacity, Math.floor(raw.autoDrainMaxRunners)))
          : capacity,
      autoDrainIdleMinutes:
        typeof raw.autoDrainIdleMinutes === "number" && Number.isFinite(raw.autoDrainIdleMinutes)
          ? Math.max(1, Math.min(60, Math.floor(raw.autoDrainIdleMinutes)))
          : defaults.autoDrainIdleMinutes,
      drainTarget:
        typeof raw.drainTarget === "number" && Number.isFinite(raw.drainTarget)
          ? Math.min(capacity, clampCount(raw.drainTarget))
          : null,
    };
  } catch {
    return defaults;
  }
}

function savePersistedSettings(strict = false): void {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    const payload: PersistedRunnerSettings = {
      capacity, managedSlots,
      fatEnabled,
      autoDrainEnabled: autoDrain.enabled,
      autoDrainMaxRunners: autoDrain.maxRunners,
      autoDrainIdleMinutes: autoDrain.idleMinutes,
      drainTarget,
    };
    const tmp = `${SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch (error) {
    if (strict) throw error;
    // non-fatal
  }
}

const initialSettings = loadPersistedSettings();

let { capacity, managedSlots, drainTarget } = initialSettings;
/** Runners above the limit that are finishing their job. */
let drainingIndexes = new Set<number>();
/** True when labels or the runner count may differ from the settings; checked on every poll. */
let needsReconcile = true;

let pendingOperations = 0;
let operationQueue: Promise<unknown> = Promise.resolve();

/** Runs operations on the runner pool one after another. */
function exclusive<T>(operation: () => Promise<T>): Promise<T> {
  pendingOperations += 1;
  const run = operationQueue.then(operation).finally(() => {
    pendingOperations -= 1;
  });
  operationQueue = run.catch(() => {});
  return run;
}

let lastAutoScaleAt = 0;
let cachedDockerCpus: number | null = null;
let fatEnabled = initialSettings.fatEnabled;

function getEffectiveLabels(): string {
  const base = (process.env.RUNNER_LABELS || "self-hosted,linux,x64,local")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== "fat-operation");
  if (fatEnabled) {
    base.push("fat-operation");
  }
  return base.join(",");
}

async function getDockerCpuCount(): Promise<number> {
  if (cachedDockerCpus !== null) return cachedDockerCpus;
  try {
    const { stdout } = await execFileAsync("docker", ["info", "--format", "{{.NCPU}}"], {
      timeout: 4000,
    });
    const n = Number(stdout.trim());
    if (Number.isFinite(n) && n > 0) {
      cachedDockerCpus = n;
      return n;
    }
  } catch {
    // fallback to host logical CPU count
  }
  cachedDockerCpus = Math.max(1, os.cpus().length);
  return cachedDockerCpus;
}

interface AutoDrainInternal {
  enabled: boolean;
  maxRunners: number;
  idleMinutes: number;
  idleSinceMs: number | null;
  lastAction: string | null;
}

const autoDrain: AutoDrainInternal = {
  enabled: initialSettings.autoDrainEnabled,
  maxRunners: initialSettings.autoDrainMaxRunners,
  idleMinutes: initialSettings.autoDrainIdleMinutes,
  idleSinceMs: null,
  lastAction: null,
};

interface DockerPsRow {
  ID?: string;
  Names?: string;
  State?: string;
  Status?: string;
}

interface DockerStatsRow {
  Name?: string;
  CPUPerc?: string;
  MemUsage?: string;
}

function parseMemToMiB(raw: string): number | null {
  const m = raw.trim().match(/^([\d.]+)\s*([KMGT]?i?B)$/i);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return null;
  const unit = m[2].toLowerCase();
  if (unit === "b") return val / (1024 * 1024);
  if (unit === "kb" || unit === "kib") return val / 1024;
  if (unit === "mb" || unit === "mib") return val;
  if (unit === "gb" || unit === "gib") return val * 1024;
  if (unit === "tb" || unit === "tib") return val * 1024 * 1024;
  return null;
}

function parsePercent(raw?: string): number | null {
  if (!raw) return null;
  const n = Number(raw.replace("%", "").trim());
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function parseJsonLines<T>(stdout: string): T[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed) as T[];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  const rows: T[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    try {
      rows.push(JSON.parse(l) as T);
    } catch {
      // ignore
    }
  }
  return rows;
}

function getAutoDrainSnapshot(): AutoDrainState {
  let shutdownInSec: number | null = null;
  if (autoDrain.enabled && autoDrain.idleSinceMs !== null) {
    const remainingMs = autoDrain.idleMinutes * 60_000 - (Date.now() - autoDrain.idleSinceMs);
    shutdownInSec = Math.max(0, Math.ceil(remainingMs / 1000));
  }
  return {
    enabled: autoDrain.enabled,
    maxRunners: autoDrain.maxRunners,
    idleMinutes: autoDrain.idleMinutes,
    idleSince: autoDrain.idleSinceMs ? new Date(autoDrain.idleSinceMs).toISOString() : null,
    shutdownInSec,
    lastAction: autoDrain.lastAction,
  };
}

async function fetchContainerStats(
  names: string[]
): Promise<Map<string, { cpuPercent?: number; memUsedMiB?: number; memLimitMiB?: number }>> {
  const map = new Map<string, { cpuPercent?: number; memUsedMiB?: number; memLimitMiB?: number }>();
  if (names.length === 0) return map;
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["stats", "--no-stream", "--format", "json", ...names],
      { timeout: 30_000 }
    );
    const rows = parseJsonLines<DockerStatsRow>(stdout);
    for (const row of rows) {
      if (!row.Name) continue;
      const cpu = parsePercent(row.CPUPerc);
      let memUsedMiB: number | undefined;
      let memLimitMiB: number | undefined;
      if (row.MemUsage) {
        const [usedStr, limitStr] = row.MemUsage.split("/");
        const used = usedStr ? parseMemToMiB(usedStr) : null;
        const limit = limitStr ? parseMemToMiB(limitStr) : null;
        if (used !== null) memUsedMiB = Math.round(used);
        if (limit !== null) memLimitMiB = Math.round(limit);
      }
      map.set(row.Name.replace(/^\//, ""), {
        cpuPercent: cpu ?? undefined,
        memUsedMiB,
        memLimitMiB,
      });
    }
  } catch {
    // stats unavailable — non-fatal
  }
  return map;
}

let latestStats: { byName: Awaited<ReturnType<typeof fetchContainerStats>>; dockerCpus: number } = {
  byName: new Map(),
  dockerCpus: 1,
};
let statsInFlight = false;
let statsUpdatedAt = 0;

/** Updates usage in the background: `docker stats` takes seconds and must not delay the status. */
function refreshStats(names: string[]): void {
  if (statsInFlight) return;
  statsInFlight = true;
  void Promise.all([fetchContainerStats(names), getDockerCpuCount()])
    .then(([byName, dockerCpus]) => {
      if (byName.size > 0) {
        latestStats = { byName, dockerCpus };
        statsUpdatedAt = Date.now();
      }
    })
    .finally(() => {
      statsInFlight = false;
    });
}

function runnerOrganization(): string | null {
  return process.env.ORG_NAME?.trim() || null;
}

function runnerNamePrefix(): string {
  return process.env.RUNNER_NAME_PREFIX?.trim() || "ci-control-local";
}

async function mintRegistrationToken(): Promise<string> {
  const org = runnerOrganization();
  if (!org) throw new Error("Set ORG_NAME in .env to start local runners.");
  const pat = process.env.GITHUB_RUNNER_PAT?.trim() || resolveGitHubToken().token;
  if (!pat) {
    throw new Error(
      "Set a runner token with organization runner write access."
    );
  }
  const res = await fetch(
    `https://api.github.com/orgs/${encodeURIComponent(org)}/actions/runners/registration-token`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${pat}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "CI-Control/0.1",
      },
    }
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(
      `Could not mint a temporary RUNNER_TOKEN (HTTP ${res.status}${body.message ? `: ${body.message}` : ""}). Check organization runner write permissions.`
    );
  }
  const data = (await res.json()) as { token?: string };
  if (!data.token) {
    throw new Error("GitHub returned no registration token.");
  }
  return data.token;
}

interface OrgRunnerRegistration {
  id: number;
  name: string;
  status: string;
  busy: boolean;
  labels: Array<{ name: string; type: "read-only" | "custom" }>;
}

function githubRunnerHeaders(pat: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${pat}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "CI-Control/0.1",
  };
}

async function runnerApi(pathSuffix: string, init: { method?: string; body?: object } = {}): Promise<Response | null> {
  const pat = process.env.GITHUB_RUNNER_PAT?.trim() || resolveGitHubToken().token;
  const org = runnerOrganization();
  if (!pat || !org) return null;
  return fetch(`https://api.github.com/orgs/${encodeURIComponent(org)}/actions/runners${pathSuffix}`, {
    method: init.method ?? "GET",
    headers: githubRunnerHeaders(pat),
    body: init.body ? JSON.stringify(init.body) : undefined,
  }).catch(() => null);
}

/** Local runner registrations by index, straight from GitHub (source of truth for `busy`), or null when unavailable. */
async function listLocalRunnerRegistrations(): Promise<Map<number, OrgRunnerRegistration> | null> {
  const prefix = `${runnerNamePrefix()}-`;
  const byIndex = new Map<number, OrgRunnerRegistration>();
  for (let page = 1; ; page++) {
    const res = await runnerApi(`?per_page=100&page=${page}`);
    if (!res?.ok) return null;
    const data = (await res.json().catch(() => null)) as { runners?: OrgRunnerRegistration[] } | null;
    if (!data?.runners) return null;
    for (const runner of data.runners) {
      const index = runner.name.startsWith(prefix) ? Number(runner.name.slice(prefix.length)) : NaN;
      if (Number.isInteger(index) && index >= 1 && index <= managedSlots &&
          runner.name === `${prefix}${index}`) {
        byIndex.set(index, runner);
      }
    }
    if (data.runners.length < 100) return byIndex;
  }
}

function runnerIndex(containerName: string): number | null {
  const match = containerName.match(/-runner-(\d+)$/);
  return match ? Number(match[1]) : null;
}

function runningIndexes(status: LocalRunnersState): number[] {
  return status.containers
    .filter((c) => c.state === "running")
    .map((c) => runnerIndex(c.name))
    .filter((index): index is number => index !== null)
    .sort((a, b) => a - b);
}

/** Replaces the custom labels of a registered runner without restarting it. */
async function setRunnerLabels(registration: OrgRunnerRegistration, labels: string[]): Promise<boolean> {
  const readOnly = new Set(
    registration.labels.filter((l) => l.type === "read-only").map((l) => l.name.toLowerCase())
  );
  const wanted = labels.filter((label) => !readOnly.has(label.toLowerCase()));
  const normalize = (names: string[]) => names.map((name) => name.toLowerCase()).sort().join(",");
  const current = registration.labels.filter((l) => l.type === "custom").map((l) => l.name);
  if (normalize(current) === normalize(wanted)) return true;
  const res = await runnerApi(`/${registration.id}/labels`, { method: "PUT", body: { labels: wanted } });
  return Boolean(res?.ok);
}

/**
 * Stops idle runners above the limit and brings labels in line with the settings.
 *
 * Busy runners take the places within the limit first, so scaling to 1 while only runner 5
 * works keeps runner 5. Busy runners above the limit lose their custom labels, which keeps
 * new jobs away, and a later pass stops them once they are idle.
 *
 * Each registration is deleted before its container is stopped: GitHub refuses (422) to
 * delete a runner that has just picked up a job, so a job can't land on a runner in the gap
 * between the check and the stop.
 *
 * Returns null, without stopping anything, when GitHub can't tell which runners are busy.
 */
async function applyLimit(
  limit: number,
  { drainBusy = true } = {}
): Promise<{ stopped: number; kept: number; labelsApplied: boolean } | null> {
  const status = await getLocalRunnersStatus(false);
  if (!status.dockerAvailable) throw new Error(status.error ?? "Docker unavailable locally.");
  const running = runningIndexes(status);

  const registrations = await listLocalRunnerRegistrations();
  if (!registrations) {
    needsReconcile = running.length > 0;
    return null;
  }

  const isBusy = (index: number) => Boolean(registrations.get(index)?.busy);
  const ranked = [...running].sort((a, b) => Number(isBusy(b)) - Number(isBusy(a)) || a - b);
  const kept = ranked.slice(0, limit);
  const unfinished: number[] = [];
  const toStop: number[] = [];

  for (const index of ranked.slice(limit)) {
    const registration = registrations.get(index);
    if (registration) {
      const res = registration.busy ? null : await runnerApi(`/${registration.id}`, { method: "DELETE" });
      if (!res || (!res.ok && res.status !== 404)) {
        unfinished.push(index);
        continue;
      }
    }
    toStop.push(index);
  }

  if (toStop.length > 0) {
    const env = { ...process.env, RUNNER_TOKEN: "stop-only", RUNNER_LABELS: getEffectiveLabels() };
    await execFileAsync(
      "docker",
      ["compose", "-f", COMPOSE_FILE, "rm", "-sf", ...toStop.map((index) => `runner-${index}`)],
      { timeout: 180_000, env }
    );
  }

  drainingIndexes = new Set(drainBusy ? unfinished : []);
  const labels = getEffectiveLabels().split(",");
  let labelsApplied = true;
  for (const index of [...kept, ...unfinished]) {
    const registration = registrations.get(index);
    // A runner that is still starting has no registration yet: check it on the next pass.
    const applied =
      registration && (await setRunnerLabels(registration, drainingIndexes.has(index) ? [] : labels));
    if (!applied) labelsApplied = false;
  }

  // Registrations left behind by containers that no longer run
  for (const [index, registration] of registrations) {
    if (!running.includes(index) && registration.status === "offline") {
      await runnerApi(`/${registration.id}`, { method: "DELETE" });
    }
  }

  if (drainTarget !== null && running.length - toStop.length <= drainTarget) {
    drainTarget = null;
    savePersistedSettings();
  }
  needsReconcile = drainingIndexes.size > 0 || !labelsApplied;
  return { stopped: toStop.length, kept: kept.length + unfinished.length, labelsApplied };
}

function currentLimit(): number {
  return autoDrain.enabled ? autoDrain.maxRunners : drainTarget ?? capacity;
}

/** Starts missing runners. Running containers are left out, because a new token would make Compose recreate them. */
async function startUpTo(count: number): Promise<void> {
  const status = await getLocalRunnersStatus(false);
  if (!status.dockerAvailable) throw new Error(status.error ?? "Docker unavailable locally.");
  const running = runningIndexes(status);
  if (running.length >= count) return;
  const missing = Array.from({ length: capacity }, (_, i) => i + 1)
    .filter((index) => !running.includes(index))
    .slice(0, count - running.length);

  const env = {
    ...process.env,
    ORG_NAME: runnerOrganization() ?? "",
    RUNNER_TOKEN: await mintRegistrationToken(),
    RUNNER_LABELS: getEffectiveLabels(),
  };
  needsReconcile = true;
  await execFileAsync(
    "docker",
    ["compose", "-f", COMPOSE_FILE, "up", "-d", ...missing.map((index) => `runner-${index}`)],
    { timeout: 300_000, env }
  );
}

export async function getLocalRunnersStatus(includeStats = true): Promise<LocalRunnersState> {
  const labels = getEffectiveLabels();
  try {
    // Plain `docker ps` answers much faster than `docker compose ps` when jobs load the machine.
    const { stdout } = await execFileAsync(
      "docker",
      ["ps", "-a", "--no-trunc", "--filter", `name=${runnerNamePrefix()}-runner-`, "--format", "json"],
      { timeout: 30_000 }
    );
    const psRows = parseJsonLines<DockerPsRow>(stdout);
    const containers: LocalRunnerContainer[] = psRows
      .filter((r) => {
        const index = runnerIndex(r.Names ?? "");
        return index !== null && index >= 1 && index <= managedSlots &&
          r.Names === `${runnerNamePrefix()}-runner-${index}`;
      })
      .map((r) => ({
        id: r.ID ?? r.Names!,
        name: r.Names!,
        state: r.State ?? "unknown",
        status: r.Status ?? "",
        runnerName: `${runnerNamePrefix()}-${runnerIndex(r.Names!) ?? ""}`,
        draining: r.State === "running" && drainingIndexes.has(runnerIndex(r.Names!) ?? -1),
      }));

    const runningNames = containers.filter((c) => c.state === "running").map((c) => c.name);
    let totalCpuPercent: number | null = null;
    let totalMemUsedMiB: number | null = null;
    let totalMemLimitMiB: number | null = null;

    if (includeStats && runningNames.length > 0) {
      refreshStats(runningNames);
      const { byName: statsMap, dockerCpus } = latestStats;
      let cpuSum = 0;
      let memSum = 0;
      let memLimit = 0;
      let hasAny = false;
      for (const c of containers) {
        if (c.state !== "running" || Date.now() - statsUpdatedAt > 60000) continue;
        const s = statsMap.get(c.name);
        if (!s) continue;
        hasAny = true;
        c.cpuPercent =
          s.cpuPercent !== undefined
            ? Math.round((s.cpuPercent / dockerCpus) * 10) / 10
            : undefined;
        c.memUsedMiB = s.memUsedMiB;
        c.memLimitMiB = s.memLimitMiB;
        if (s.cpuPercent !== undefined) cpuSum += s.cpuPercent;
        if (s.memUsedMiB !== undefined) memSum += s.memUsedMiB;
        if (s.memLimitMiB !== undefined) memLimit = Math.max(memLimit, s.memLimitMiB);
      }
      if (hasAny) {
        totalCpuPercent = Math.min(100, Math.round((cpuSum / dockerCpus) * 10) / 10);
        totalMemUsedMiB = Math.round(memSum);
        totalMemLimitMiB = memLimit > 0 ? Math.round(memLimit) : null;
      }
    }

    return {
      capacity,
      organization: runnerOrganization(),
      dockerAvailable: true,
      runningCount: runningNames.length,
      targetCount: autoDrain.enabled
        ? autoDrain.maxRunners
        : Math.min(runningNames.length, drainTarget ?? capacity),
      containers,
      labels,
      fatEnabled,
      totalCpuPercent,
      totalMemUsedMiB,
      totalMemLimitMiB,
      autoDrain: getAutoDrainSnapshot(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Missing daemon socket/pipe is expected while Docker Desktop is stopped.
    // Keep permission failures, missing CLI and other errors visible.
    const dockerOffline = /dockerDesktop(?:Linux|Windows)Engine|pipe[\\/]docker_engine|docker\.sock/i.test(msg)
      && /cannot find the file|no such file or directory|connection refused|nie można odnaleźć określonego pliku/i.test(msg);
    return {
      capacity,
      organization: runnerOrganization(),
      dockerAvailable: false,
      dockerOffline,
      runningCount: 0,
      targetCount: autoDrain.enabled ? autoDrain.maxRunners : 0,
      containers: [],
      labels,
      fatEnabled,
      totalCpuPercent: null,
      totalMemUsedMiB: null,
      totalMemLimitMiB: null,
      autoDrain: getAutoDrainSnapshot(),
      error: dockerOffline ? "Docker is offline." : msg.includes("ENOENT") ? "Docker is missing or not in PATH." : msg,
    };
  }
}

/**
 * Applies the number picked in the dashboard: the upper limit when Auto is on, the exact
 * count otherwise. 0 also turns Auto off. Busy runners always finish their job first.
 */
export async function setRunnerCount(count: number): Promise<LocalRunnersState> {
  const target = Math.min(capacity, clampCount(count));
  if (target === 0) autoDrain.enabled = false;
  if (autoDrain.enabled) {
    autoDrain.maxRunners = target;
  } else {
    drainTarget = target;
  }
  autoDrain.idleSinceMs = null;
  needsReconcile = true;
  savePersistedSettings();

  return exclusive(async () => {
    if (!autoDrain.enabled && drainTarget !== null) await startUpTo(drainTarget);
    const result = await applyLimit(currentLimit());
    const status = await getLocalRunnersStatus(true);
    if (!result && status.runningCount > currentLimit()) {
      throw new Error("Runner status unavailable. Nothing stopped. Retrying automatically.");
    }
    return status;
  });
}

/** Adds or removes the fat-operation label on running runners, without a restart. */
export async function setFatMode(enabled: boolean): Promise<LocalRunnersState> {
  fatEnabled = enabled;
  needsReconcile = true;
  savePersistedSettings();
  return exclusive(async () => {
    const before = await getLocalRunnersStatus(false);
    if (before.dockerAvailable && before.runningCount > 0 && !(await applyLimit(currentLimit()))) {
      throw new Error("GitHub unavailable. Runner labels will be retried automatically.");
    }
    return getLocalRunnersStatus(true);
  });
}

/** Keep tracking previously enabled slots until high-numbered busy runners finish. */
export async function configureRunnerPool(limit: number, idleMinutes: number): Promise<LocalRunnersState> {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LOCAL_RUNNERS ||
      !Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 60) {
    throw new Error("Invalid runner settings");
  }
  return exclusive(async () => {
    const previous = { capacity, managedSlots, drainTarget, ...autoDrain };
    autoDrain.maxRunners = autoDrain.maxRunners === capacity ? limit : Math.min(limit, autoDrain.maxRunners);
    autoDrain.idleMinutes = idleMinutes;
    capacity = limit;
    managedSlots = Math.max(managedSlots, limit);
    if (drainTarget !== null) drainTarget = Math.min(limit, drainTarget);
    try {
      savePersistedSettings(true);
    } catch (error) {
      ({ capacity, managedSlots, drainTarget } = previous);
      autoDrain.maxRunners = previous.maxRunners;
      autoDrain.idleMinutes = previous.idleMinutes;
      throw error;
    }
    needsReconcile = true;
    return getLocalRunnersStatus(false);
  });
}

export async function configureAutoDrain(patch: {
  enabled?: boolean;
  maxRunners?: number;
  idleMinutes?: number;
}): Promise<LocalRunnersState> {
  if (typeof patch.enabled === "boolean" && patch.enabled !== autoDrain.enabled) {
    // Switching the mode neither starts nor stops anything by itself.
    const { runningCount, targetCount } = await getLocalRunnersStatus(false);
    if (patch.enabled) {
      autoDrain.maxRunners = Math.max(autoDrain.maxRunners, targetCount);
      drainTarget = null;
    } else {
      drainTarget = runningCount > autoDrain.maxRunners ? autoDrain.maxRunners : null;
    }
    needsReconcile = true;
    autoDrain.enabled = patch.enabled;
    autoDrain.idleSinceMs = null;
    autoDrain.lastAction = patch.enabled ? "Auto-drain enabled" : "Auto-drain disabled";
  }
  if (typeof patch.maxRunners === "number" && Number.isFinite(patch.maxRunners)) {
    autoDrain.maxRunners = Math.max(1, Math.min(capacity, Math.floor(patch.maxRunners)));
  }
  if (typeof patch.idleMinutes === "number" && Number.isFinite(patch.idleMinutes)) {
    autoDrain.idleMinutes = Math.max(1, Math.min(60, Math.floor(patch.idleMinutes)));
  }
  savePersistedSettings();
  return getLocalRunnersStatus(true);
}

/** Runs after every poll: finishes pending scale-downs and label changes, then lets Auto scale the pool. */
export async function evaluateAutoDrain(snapshot: DashboardSnapshot): Promise<void> {
  if (!runnerOrganization() || pendingOperations > 0) return;
  if (!needsReconcile && !autoDrain.enabled) return;
  await exclusive(async () => {
    if (needsReconcile) {
      const status = await getLocalRunnersStatus(false);
      if (status.dockerAvailable && status.runningCount > 0) {
        await applyLimit(currentLimit());
      } else if (status.dockerAvailable) {
        drainingIndexes.clear();
        drainTarget = null;
        needsReconcile = false;
        savePersistedSettings();
      }
    }
    if (autoDrain.enabled) await autoScale(snapshot);
  }).catch((err) => {
    autoDrain.lastAction = `Runner error: ${err instanceof Error ? err.message : String(err)}`;
    console.error(`[CI Control] ${autoDrain.lastAction}`);
  });
}

async function autoScale(snapshot: DashboardSnapshot): Promise<void> {
  const org = runnerOrganization()?.toLowerCase();
  const prefix = runnerNamePrefix();
  const runnerLabels = new Set(getEffectiveLabels().toLowerCase().split(",").map((label) => label.trim()));
  const inOrg = (repoFullName: string) => repoFullName.split("/")[0].toLowerCase() === org;
  const eligibleQueued = snapshot.queuedJobs.filter(
    (j) =>
      inOrg(j.repoFullName) &&
      j.status !== "pending" &&
      j.status !== "waiting" &&
      j.labels.some((label) => label.toLowerCase() === "self-hosted") &&
      j.labels.every((label) => runnerLabels.has(label.toLowerCase()))
  ).length;
  const activeLocalJobs = snapshot.activeJobs.filter(
    (j) => inOrg(j.repoFullName) && j.runnerName?.startsWith(`${prefix}-`)
  ).length;

  const status = await getLocalRunnersStatus(false);
  if (!status.dockerAvailable) return;
  const now = Date.now();

  if (eligibleQueued > 0) {
    autoDrain.idleSinceMs = null;
    // Account for BOTH busy local runners and still-queued jobs!
    const desired = Math.min(autoDrain.maxRunners, activeLocalJobs + eligibleQueued);
    if (desired > status.runningCount && now - lastAutoScaleAt > AUTO_SCALE_COOLDOWN_MS) {
      lastAutoScaleAt = now;
      autoDrain.lastAction = `Auto-start ${desired} runners (busy: ${activeLocalJobs}, queue: ${eligibleQueued})`;
      console.log(`[CI Control] ${autoDrain.lastAction}`);
      await startUpTo(desired);
    }
    return;
  }

  // In-progress runs whose jobs could not be fetched have no runner name: they may be
  // running on a local runner, so they count as busy.
  const unattributedActive = snapshot.activeJobs.filter((j) => inOrg(j.repoFullName) && !j.runnerName).length;
  if (activeLocalJobs + unattributedActive >= status.runningCount) {
    autoDrain.idleSinceMs = null;
    return;
  }

  // A failed or partial poll is no proof of idleness: never start or finish the countdown on it.
  if (snapshot.lastError) return;

  autoDrain.idleSinceMs ??= now;
  if (now - autoDrain.idleSinceMs < autoDrain.idleMinutes * 60_000) return;

  // Some runners were spare for the whole countdown: stop the ones that are idle now.
  autoDrain.idleSinceMs = null;
  lastAutoScaleAt = now;
  const result = await applyLimit(0, { drainBusy: false });
  autoDrain.lastAction = !result
    ? "Auto-stop paused. GitHub runner status unavailable"
    : result.kept > 0
      ? `Auto-stop: stopped ${result.stopped}, ${result.kept} still busy`
      : `Auto-stop after ${autoDrain.idleMinutes}m idle`;
  console.log(`[CI Control] ${autoDrain.lastAction}`);
}
