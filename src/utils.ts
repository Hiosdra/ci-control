export function formatDuration(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}

export function formatShortDuration(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export function formatRelativeTime(iso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 15) return "now";
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
}

let names: Record<string, string> = {};
let pools: Record<string, string> = {};

export function configureNames(aliases = {}, runnerPools = {}) {
  names = aliases;
  pools = runnerPools;
}

export function shortRepoName(repo: string): string {
  return Object.hasOwn(names, repo) ? names[repo] : repo;
}

export function shortRunnerName(name: string): string {
  for (const [prefix, pool] of Object.entries(pools)) {
    if (name.startsWith(prefix)) return pool + " · " + name.slice(prefix.length).replace(/^-/, "").slice(0, 4);
  }
  if (name.length > 22) return `${name.slice(0, 18)}…`;
  return name;
}

export function isErrorLogLine(line: string): boolean {
  const diagnostic = line.replace(/\b0\s+(?:errors?|failed|failures?)\b/gi, "");
  return /\b(error|failed|fatal|exception|panic)\b|\bexit code [1-9]|\w+(?:Error|Exception):/i.test(diagnostic);
}
