import { request, openStream } from "./transport";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Gauge,
  GitBranch,
  GitPullRequest,
  LoaderCircle,
  Pin,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Square,
  X,
  XCircle,
} from "lucide-react";
import type {
  DashboardSnapshot,
  FailedRunItem,
  JobItem,
  LocalRunnersState,
  OpenPrItem,
} from "../shared/types";
import {
  configureNames,
  formatDuration,
  formatRelativeTime,
  formatShortDuration,
  shortRepoName,
  shortRunnerName,
} from "./utils";
import { parseGitHubLogs } from "./logs";
import { groupFailures, groupJobs, prKey, queueHint, relatedPr } from "./activity";
import { PerfRadarDrawer } from "./PerfRadarDrawer";
import { Menu, MenuSwitch } from "./Menu";
import { LogViewerDrawer, type LogDrawerData } from "./LogViewerDrawer";

const OTHER_OWNERS = ":other";

interface Toast {
  id: number;
  kind: "ok" | "err";
  text: string;
  undo?: () => void;
}

function encodeRepoPath(repoFullName: string): string {
  return repoFullName
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

// Fetch at most two visible previews at a time. Retain only the first diagnostic.
const previews = new Map<string, Promise<string>>();
let pending = 0;
const waiting: Array<() => void> = [];

async function previewError(url: string) {
  if (pending >= 2) await new Promise<void>((resume) => waiting.push(resume));
  pending++;
  try {
    const result = await request(url, { signal: AbortSignal.timeout(15000) });
    if (!result.ok) throw new Error("Log unavailable");
    const { logs } = await result.json();
    const { lines, firstErrorIdx } = parseGitHubLogs(logs ?? "");
    return lines[firstErrorIdx]?.text.slice(0, 320) ?? "";
  } catch {
    previews.delete(url);
    return "";
  } finally {
    pending--;
    waiting.shift()?.();
  }
}

function FailurePreview({ url, open }: { url: string; open: () => void }) {
  const element = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let disposed = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || disposed) return;
      observer.disconnect();
      if (!previews.has(url)) {
        if (previews.size >= 80) previews.delete(previews.keys().next().value!);
        previews.set(url, previewError(url));
      }
      void previews.get(url)!.then((text) => {
        if (!disposed) setMessage(text);
      });
    });
    observer.observe(element.current!);
    return () => { disposed = true; observer.disconnect(); };
  }, [url]);
  return (
    <div ref={element} className="failure-preview">
      {message && <button title={message} onClick={open}>{message}</button>}
    </div>
  );
}

function apiPost(url: string, body?: unknown): Promise<Response> {
  return request(url, {
    method: "POST",
    headers: {
      "X-JSCI": "1",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

type CiStatus = OpenPrItem["ciStatus"];
type CiBucket = "failing" | "approval" | "active" | "passing" | "none";

const CI_BUCKETS: Array<{ bucket: CiBucket; status: CiStatus; label: string }> = [
  { bucket: "failing", status: "failing", label: "Failed checks" },
  { bucket: "approval", status: "approval", label: "Awaiting approval" },
  { bucket: "active", status: "running", label: "Running or queued" },
  { bucket: "passing", status: "passing", label: "CI passed" },
];

/** Most urgent first. */
const CI_RANK: Record<CiStatus, number> = {
  failing: 0,
  approval: 1,
  queued: 2,
  running: 3,
  passing: 4,
  none: 5,
};

function ciBucket(status: CiStatus): CiBucket {
  return status === "running" || status === "queued" ? "active" : status;
}

function ciDescription(pr: OpenPrItem): string {
  const progress = `${pr.passedWorkflows}/${pr.totalWorkflows} workflows passed`;
  switch (pr.ciStatus) {
    case "failing":
      return `CI failed: ${pr.failedRuns.map((run) => run.workflowName).join(", ")} · ${progress}`;
    case "approval":
      return `Workflows awaiting approval: ${pr.approvalRuns.length}`;
    case "running":
      return `Running · ${progress} · active jobs: ${pr.runningJobs}`;
    case "queued":
      return `Queued · ${progress} · queued jobs: ${pr.queuedJobs}`;
    case "passing":
      return `CI passed · ${progress}`;
    default:
      return "No CI runs";
  }
}

function prDetails(pr: OpenPrItem) {
  return `${pr.repoFullName} #${pr.number} · @${pr.author}\n${pr.title}\n${pr.headRef} → ${pr.baseRef}\n${ciDescription(pr)}`;
}

function SeriesSummary({ prs }: { prs: OpenPrItem[] }) {
  const buckets = [...CI_BUCKETS, { bucket: "none", status: "none" as const, label: "No CI" }];
  return (
    <span className="series-summary">
      {buckets.map(({ bucket, status, label }) => {
        const count = prs.filter((pr) => ciBucket(pr.ciStatus) === bucket).length;
        return count ? (
          <span key={bucket} role="img" aria-label={`${label}: ${count}`} title={label}>
            <CiIcon status={status} size={12} />{count}
          </span>
        ) : null;
      })}
    </span>
  );
}

function CiIcon({ status, size = 15 }: { status: CiStatus; size?: number }) {
  const props = { size, className: `ci-icon ${status}`, "aria-hidden": true };
  switch (status) {
    case "failing":
      return <XCircle {...props} />;
    case "approval":
      return <CircleAlert {...props} />;
    case "running":
      return <LoaderCircle {...props} />;
    case "queued":
      return <Clock {...props} />;
    case "passing":
      return <CheckCircle2 {...props} />;
    default:
      return <CircleDashed {...props} />;
  }
}

interface PrStackNode {
  pr: OpenPrItem;
  children: PrStackNode[];
}

type PrDisplayGroup =
  | { kind: "node"; node: PrStackNode }
  | { kind: "branch_group"; key: string; repo: string; baseRef: string; nodes: PrStackNode[] }
  | { kind: "series"; key: string; prs: OpenPrItem[] };

const GENERIC_BRANCH = /^(main|master|dev|develop|patch-\d+)$/i;

/** Joins standalone PRs that one author opened from the same branch name in several repos of one owner. */
function groupPrSeries(groups: PrDisplayGroup[]): PrDisplayGroup[] {
  const seriesKey = (entry: PrDisplayGroup): string | null => {
    if (entry.kind !== "node" || entry.node.children.length > 0) return null;
    const { repoFullName, author, headRef } = entry.node.pr;
    return GENERIC_BRANCH.test(headRef) ? null : `${repoFullName.split("/")[0]}:${author}:${headRef}`;
  };

  const prsByKey = new Map<string, OpenPrItem[]>();
  for (const entry of groups) {
    const key = seriesKey(entry);
    if (key && entry.kind === "node") prsByKey.set(key, [...(prsByKey.get(key) ?? []), entry.node.pr]);
  }

  const added = new Set<string>();
  return groups.flatMap((entry): PrDisplayGroup[] => {
    const key = seriesKey(entry);
    const prs = key ? prsByKey.get(key) : undefined;
    if (!key || !prs || new Set(prs.map((pr) => pr.repoFullName)).size < 2) return [entry];
    if (added.has(key)) return [];
    added.add(key);
    return [{ kind: "series", key, prs }];
  });
}

function buildPrStackGroups(prs: OpenPrItem[]): PrDisplayGroup[] {
  const byRepoHead = new Map<string, PrStackNode>();
  const allNodes: PrStackNode[] = prs.map((pr) => {
    const node: PrStackNode = { pr, children: [] };
    byRepoHead.set(`${pr.repo}:${pr.headRef}`, node);
    return node;
  });

  const attached = new Set<PrStackNode>();

  for (const node of allNodes) {
    const parent = byRepoHead.get(`${node.pr.repo}:${node.pr.baseRef}`);
    if (!parent || parent === node) continue;
    // Prevent cycles
    let cur: PrStackNode | undefined = parent;
    let cycle = false;
    const seen = new Set<PrStackNode>([node]);
    while (cur) {
      if (seen.has(cur)) {
        cycle = true;
        break;
      }
      seen.add(cur);
      const nextParent = byRepoHead.get(`${cur.pr.repo}:${cur.pr.baseRef}`);
      cur = nextParent && nextParent !== cur ? nextParent : undefined;
    }
    if (!cycle) {
      parent.children.push(node);
      attached.add(node);
    }
  }

  const roots = allNodes.filter((n) => !attached.has(n));

  // Group orphaned roots that share the same non-master/main baseRef in the same repo (when >= 2)
  const sharedBaseCount = new Map<string, number>();
  for (const r of roots) {
    if (r.pr.baseRef !== "master" && r.pr.baseRef !== "main") {
      const k = `${r.pr.repo}:${r.pr.baseRef}`;
      sharedBaseCount.set(k, (sharedBaseCount.get(k) ?? 0) + 1);
    }
  }

  const branchGroups = new Map<string, { repo: string; baseRef: string; nodes: PrStackNode[] }>();
  const result: PrDisplayGroup[] = [];

  for (const r of roots) {
    const k = `${r.pr.repo}:${r.pr.baseRef}`;
    if (
      r.pr.baseRef !== "master" &&
      r.pr.baseRef !== "main" &&
      (sharedBaseCount.get(k) ?? 0) >= 2
    ) {
      let grp = branchGroups.get(k);
      if (!grp) {
        grp = { repo: r.pr.repo, baseRef: r.pr.baseRef, nodes: [] };
        branchGroups.set(k, grp);
        result.push({ kind: "branch_group", key: k, repo: r.pr.repo, baseRef: r.pr.baseRef, nodes: grp.nodes });
      }
      grp.nodes.push(r);
    } else {
      result.push({ kind: "node", node: r });
    }
  }

  return result;
}

function useStoredBool(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [val, setVal] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? initial : saved === "true";
    } catch {
      return initial;
    }
  });
  const update = (next: boolean) => {
    setVal(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // ignore
    }
  };
  return [val, update];
}

function useStoredSet(key: string): [Set<string>, (item: string) => void, (item: string) => void, () => void] {
  const [items, setItems] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  const persist = (next: string[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const add = useCallback((item: string) => {
    setItems((prev) => {
      if (prev.includes(item)) return prev;
      const next = [...prev, item].slice(-300);
      persist(next);
      return next;
    });
  }, []);

  const remove = useCallback((item: string) => {
    setItems((prev) => {
      const next = prev.filter((x) => x !== item);
      persist(next);
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    setItems([]);
    persist([]);
  }, []);

  const setObj = useMemo(() => new Set(items), [items]);
  return [setObj, add, remove, clear];
}

export function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const canWrite = snapshot?.access?.actions === true;
  const canManage = snapshot?.access?.runners === true;
  const [pinned, setPinned] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const pinnedPr = snapshot?.openPrs.find((p) => prKey(p.repoFullName, p.number) === pinned);
  const pin = pinnedPr ? pinned : null;
  const highlight = hovered ?? focused;
  const relatedProps = (id: string | null) => id ? {
    "data-related": highlight === id || undefined,
    onMouseEnter: () => setHovered(id),
    onMouseLeave: () => setHovered(null),
    onFocus: () => setFocused(id),
    onBlur: () => setFocused(null),
  } : {};
  useEffect(() => {
    if (!pinnedPr) setPinned(null);
  }, [pinnedPr]);
  const prList = useRef<HTMLDivElement>(null);
  const previousListPosition = useRef<{ pane: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    setHovered(null);
    setFocused(null);
    const saved = previousListPosition.current;
    if (!pin && saved) {
      saved.pane.scrollTop = saved.top;
      previousListPosition.current = null;
    }
  }, [pin]);

  const togglePin = (pr: OpenPrItem) => {
    const list = prList.current;
    if (!pin && list) {
      const pane = list.scrollTop ? list : list.closest<HTMLElement>(".workspace") ?? list;
      previousListPosition.current = { pane, top: pane.scrollTop };
      pane.scrollTop = 0;
    }
    setPinned(pin ? null : prKey(pr.repoFullName, pr.number));
  };
  const scrollAnchor = useRef<{ pane: HTMLElement; id: string; top: number } | null>(null);

  // Keep the first visible PR in place when a poll reorders the list.
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (!anchor || !prList.current) return;
    const row = prList.current.querySelector<HTMLElement>(`[data-row="${CSS.escape(anchor.id)}"]`);
    if (row) anchor.pane.scrollTop += row.getBoundingClientRect().top - anchor.top;
  }, [snapshot]);
  const [connected, setConnected] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<Record<string, boolean>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [logDrawer, setLogDrawer] = useState<LogDrawerData | null>(null);
  const [radarOpen, setRadarOpen] = useState(false);
  const [localRunners, setLocalRunners] = useState<LocalRunnersState | null>(null);

  // Persistent filters
  const [ownerFilter, setOwnerFilter] = useState(() => {
    try {
      return localStorage.getItem("ci-control:owner") ?? "";
    } catch {
      return "";
    }
  });

  const updateOwnerFilter = (owner: string) => {
    setPinned(null);
    setOwnerFilter(owner);
    try {
      localStorage.setItem("ci-control:owner", owner);
    } catch {}
  };

  const [hiddenOrganizations, hideOrganization, showOrganization] = useStoredSet("ci-control:hidden-organizations");
  const [compact, setCompact] = useStoredBool("ci-control:compact", false);
  const [reduceMotion, setReduceMotion] = useStoredBool("ci-control:reduce-motion", false);
  const [poolDraft, setPoolDraft] = useState<{ capacity?: string; idleMinutes?: string }>({});
  const [poolMessage, setPoolMessage] = useState("");
  const orgSettings = useRef<HTMLDialogElement>(null);

  const [hideWasm, setHideWasm] = useStoredBool("jsci:hideWasm", false);
  const [showSuperseded, setShowSuperseded] = useStoredBool("jsci:showSuperseded", false);
  const [hideDraftPrs, setHideDraftPrs] = useStoredBool("jsci:hideDraftPrs", false);
  const [onlyMyPrs, setOnlyMyPrs] = useStoredBool("jsci:onlyMyPrs", false);
  const [groupStacks, setGroupStacks] = useStoredBool("jsci:groupStacks", true);
  const [expandedSeries, setExpandedSeries] = useState<Set<string>>(() => new Set());
  const [ciFilter, setCiFilter] = useState<CiBucket | null>(null);
  const [prSort, setPrSort] = useState<"updated" | "ci">("updated");
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [selectedPrUrls, setSelectedPrUrls] = useState<Set<string>>(() => new Set());

  // Persistent manually-hidden items
  const [dismissedRuns, dismissRun, restoreRun, clearDismissedRuns] =
    useStoredSet("jsci:dismissedRuns");
  const [dismissedPrs, dismissPr, restorePr, clearDismissedPrs] =
    useStoredSet("jsci:dismissedPrs");
  const [showHiddenRuns, setShowHiddenRuns] = useState(false);
  const [showHiddenPrs, setShowHiddenPrs] = useState(false);

  const pushToast = (kind: "ok" | "err", text: string, undo?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, kind, text, undo }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  };

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      es = openStream();
      es.onopen = () => setConnected(true);
      es.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as DashboardSnapshot;
          const list = prList.current;
          const pane = list && (list.scrollTop ? list : list.closest<HTMLElement>(".workspace"));
          if (list && pane && pane.scrollTop > 0) {
            const edge = pane.getBoundingClientRect().top;
            for (const row of list.querySelectorAll<HTMLElement>("[data-row]")) {
              const rect = row.getBoundingClientRect();
              if (rect.bottom <= edge) continue;
              scrollAnchor.current = { pane, id: row.dataset.row!, top: rect.top };
              break;
            }
          }
          configureNames(data.aliases, data.runnerPools);
          setSnapshot(data);
          setConnected(true);
        } catch {
          // ignore
        }
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!closed) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, []);

  // "/" focuses search, Escape clears the PR selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement;
      const typing = target.matches("textarea, select, input:not([type=checkbox])");
      if (document.querySelector(":popover-open, dialog[open], .drawer-backdrop")) return;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        searchInput.current?.focus();
      } else if (e.key === "Escape" && !typing) {
        if (selectedPrUrls.size) setSelectedPrUrls(new Set());
        else setPinned(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedPrUrls.size]);

  const [runnerError, setRunnerError] = useState(false);
  const runnerRequest = useRef(0);
  const readingRunners = useRef(false);
  const fetchLocalRunners = async () => {
    readingRunners.current = true;
    const id = ++runnerRequest.current;
    try {
      const res = await request("/api/local-runners", { signal: AbortSignal.timeout(35000) });
      if (!res.ok) throw new Error();
      const body = await res.json() as LocalRunnersState;
      if (id !== runnerRequest.current) return;
      setLocalRunners(body);
      setRunnerError(false);
    } catch {
      if (id === runnerRequest.current) setRunnerError(true);
    } finally {
      if (id === runnerRequest.current) readingRunners.current = false;
    }
  };

  useEffect(() => {
    void fetchLocalRunners();
    const t = setInterval(() => {
      if (!readingRunners.current) void fetchLocalRunners();
    }, 20_000);
    return () => clearInterval(t);
  }, []);

  const scaleRunners = async (count: number) => {
    const isLimit = Boolean(localRunners?.autoDrain.enabled) && count > 0;
    setBusyAction((p) => ({ ...p, scaleRunners: true }));
    setLocalRunners((prev) => prev && { ...prev, targetCount: count });
    try {
      const res = await apiPost(`/api/local-runners/scale/${count}`);
      const body = (await res.json().catch(() => ({}))) as LocalRunnersState & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      runnerRequest.current++;
      readingRunners.current = false;
      setRunnerError(false);
      setLocalRunners(body);
      const draining = body.containers.filter((c) => c.draining).length;
      pushToast(
        "ok",
        (isLimit ? `Auto limit: ${count}` : count === 0 ? "Stopped idle runners" : `Runners: ${count}`) +
          (draining > 0 ? ` · finishing before shutdown: ${draining}` : "")
      );
    } catch (e) {
      pushToast("err", `Runners: ${e instanceof Error ? e.message : e}`);
      void fetchLocalRunners();
    } finally {
      setBusyAction((p) => ({ ...p, scaleRunners: false }));
    }
  };

  const savePool = async () => {
    if (!localRunners || !canManage || busyAction.settings) return;
    setBusyAction(p => ({ ...p, settings: true }));
    setPoolMessage("");
    try {
      const res = await apiPost("/api/local-runners/settings", {
        capacity: Number(poolDraft.capacity ?? localRunners.capacity),
        idleMinutes: Number(poolDraft.idleMinutes ?? localRunners.autoDrain.idleMinutes),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not save settings");
      runnerRequest.current++;
      readingRunners.current = false;
      setRunnerError(false);
      setLocalRunners(body);
      setPoolDraft({});
      setPoolMessage("Saved. Runner changes apply on the next poll.");
    } catch (error) {
      setPoolMessage(error instanceof Error ? error.message : "Could not save settings");
    } finally {
      setBusyAction(p => ({ ...p, settings: false }));
    }
  };

  const toggleAutoDrain = async () => {
    const nextEnabled = !(localRunners?.autoDrain?.enabled ?? false);
    setBusyAction((p) => ({ ...p, autoDrain: true }));
    try {
      const res = await apiPost("/api/local-runners/auto-drain", { enabled: nextEnabled });
      const body = (await res.json().catch(() => ({}))) as LocalRunnersState & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      runnerRequest.current++;
      readingRunners.current = false;
      setRunnerError(false);
      setLocalRunners(body);
      pushToast(
        "ok",
        nextEnabled
          ? `Auto enabled, limit: ${body.autoDrain.maxRunners}`
          : "Auto disabled. Running containers will stay up"
      );
    } catch (e) {
      pushToast("err", `Auto-drain: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusyAction((p) => ({ ...p, autoDrain: false }));
    }
  };

  const toggleFatMode = async () => {
    const nextEnabled = !(localRunners?.fatEnabled ?? false);
    setBusyAction((p) => ({ ...p, fatMode: true }));
    try {
      const res = await apiPost("/api/local-runners/fat", { enabled: nextEnabled });
      const body = (await res.json().catch(() => ({}))) as LocalRunnersState & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      runnerRequest.current++;
      readingRunners.current = false;
      setRunnerError(false);
      setLocalRunners(body);
      pushToast(
        "ok",
        nextEnabled
          ? "Fat enabled. Runners accept fat-operation jobs"
          : "Fat disabled"
      );
    } catch (e) {
      pushToast("err", `Fat: ${e instanceof Error ? e.message : e}`);
      void fetchLocalRunners();
    } finally {
      setBusyAction((p) => ({ ...p, fatMode: false }));
    }
  };

  const myLogin = snapshot?.currentUser ?? null;
  const organizations = useMemo(
    () => [...(snapshot?.organizations ?? [])].sort((a, b) => a.localeCompare(b)),
    [snapshot?.organizations]
  );
  const organizationKeys = useMemo(
    () => new Set(organizations.map((org) => org.toLowerCase())),
    [organizations]
  );
  const visibleOrganizations = organizations.filter((org) => !hiddenOrganizations.has(org.toLowerCase()));
  const otherOwners = useMemo(() => {
    const repoOwners = snapshot?.repos.map((repo) => repo.fullName.split("/")[0]) ?? [];
    const owners = [...repoOwners, ...(myLogin ? [myLogin] : [])];
    return [...new Map(owners.map((owner) => [owner.toLowerCase(), owner])).values()]
      .filter((owner) => !organizationKeys.has(owner.toLowerCase()) && !hiddenOrganizations.has(owner.toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
  }, [snapshot?.repos, myLogin, organizationKeys, hiddenOrganizations]);

  const useScopeButtons = visibleOrganizations.length <= 3;
  const ownerOptions = [
    { value: "", label: "All" },
    ...visibleOrganizations.map((org) => ({ value: org.toLowerCase(), label: org })),
    ...(otherOwners.length ? [{ value: OTHER_OWNERS, label: "Other" }] : []),
    ...(!useScopeButtons ? otherOwners.map((owner) => ({
      value: owner.toLowerCase(),
      label: owner === myLogin ? `My repositories (${owner})` : owner,
    })) : []),
  ];
  const ownerKey = ownerFilter.toLowerCase();
  const selectedOwner = ownerOptions.some((option) => option.value === ownerKey)
    ? ownerKey
    : useScopeButtons && otherOwners.some((owner) => owner.toLowerCase() === ownerKey)
      ? OTHER_OWNERS
      : "";
  const matchesOwner = useCallback((repoFullName: string) => {
    const owner = repoFullName.split("/")[0].toLowerCase();
    if (hiddenOrganizations.has(owner)) return false;
    if (selectedOwner === OTHER_OWNERS) return !organizationKeys.has(owner);
    return !selectedOwner || owner === selectedOwner;
  }, [hiddenOrganizations, organizationKeys, selectedOwner]);

  const toggleOrganization = (org: string, visible: boolean) => {
    const key = org.toLowerCase();
    if (visible) {
      showOrganization(key);
    } else {
      hideOrganization(key);
      if (key === ownerKey) updateOwnerFilter("");
    }
  };

  const searchLower = search.trim().toLowerCase();
  const logAbortRef = useRef<AbortController | null>(null);

  const matchesCommon = useCallback(
    (
      repoFullName: string,
      searchableFields: Array<string | number | undefined | null>
    ) => {
      if (!matchesOwner(repoFullName)) return false;
      if (searchLower) {
        const hay = searchableFields
          .filter((x) => x !== null && x !== undefined)
          .map((x) => String(x).toLowerCase())
          .join(" ");
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    },
    [matchesOwner, searchLower]
  );

  const activeJobs = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.activeJobs.filter((j) =>
      (!pin || relatedPr(j) === pin) && matchesCommon(j.repoFullName, [
        j.repo,
        j.repoFullName,
        shortRepoName(j.repo),
        j.workflowName,
        j.jobName,
        j.headBranch,
        j.runnerName,
        j.actor,
        j.pr?.number ? `#${j.pr.number}` : "",
        j.pr?.title,
        j.pr?.author,
        ...j.labels,
      ])
    );
  }, [snapshot, matchesCommon, pin]);

  const queuedJobs = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.queuedJobs.filter((j) =>
      (!pin || relatedPr(j) === pin) && matchesCommon(j.repoFullName, [
        j.repo,
        j.repoFullName,
        shortRepoName(j.repo),
        j.workflowName,
        j.jobName,
        j.headBranch,
        j.actor,
        j.pr?.number ? `#${j.pr.number}` : "",
        j.pr?.title,
        j.pr?.author,
        ...j.labels,
      ])
    );
  }, [snapshot, matchesCommon, pin]);

  const activeGroups = useMemo(() => groupJobs(activeJobs), [activeJobs]);
  const queuedGroups = useMemo(() => groupJobs([...queuedJobs].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
  )), [queuedJobs]);

  const failedRunsBase = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.failedRuns.filter((r) => {
      if (pin && relatedPr(r) !== pin) return false;
      if (!showSuperseded && r.isSuperseded) return false;
      return matchesCommon(r.repoFullName, [
        r.repo,
        r.repoFullName,
        shortRepoName(r.repo),
        r.workflowName,
        r.displayTitle,
        r.headBranch,
        r.actor,
        r.pr?.number ? `#${r.pr.number}` : "",
        r.pr?.title,
        r.pr?.author,
        ...r.failedJobs.map((fj) => fj.name),
      ]);
    });
  }, [snapshot, matchesCommon, showSuperseded, pin]);

  const hiddenFailedCount = useMemo(
    () => failedRunsBase.filter((r) => dismissedRuns.has(`${r.repo}:${r.id}`)).length,
    [failedRunsBase, dismissedRuns]
  );

  const failedRuns = useMemo(
    () =>
      showHiddenRuns
        ? failedRunsBase
        : failedRunsBase.filter((r) => !dismissedRuns.has(`${r.repo}:${r.id}`)),
    [failedRunsBase, dismissedRuns, showHiddenRuns]
  );

  const failureGroups = useMemo(() => groupFailures(failedRuns), [failedRuns]);

  const openPrsBase = useMemo(() => {
    if (!snapshot) return [];
    const filtered = snapshot.openPrs.filter((pr) => {
      if (pin && prKey(pr.repoFullName, pr.number) !== pin) return false;
      if (hideWasm && pr.repoGroup === "engines") return false;
      if (hideDraftPrs && pr.draft) return false;
      if (onlyMyPrs && myLogin && pr.author.toLowerCase() !== myLogin.toLowerCase()) return false;
      return matchesCommon(pr.repoFullName, [
        pr.repo,
        pr.repoFullName,
        shortRepoName(pr.repo),
        `#${pr.number}`,
        pr.title,
        pr.author,
        pr.headRef,
        pr.baseRef,
        ...pr.labels.map((l) => l.name),
      ]);
    });

    if (prSort === "ci") {
      return [...filtered].sort((a, b) => {
        if (a.ciStatus !== b.ciStatus) return CI_RANK[a.ciStatus] - CI_RANK[b.ciStatus];
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
    }
    return filtered;
  }, [snapshot, matchesCommon, hideWasm, hideDraftPrs, onlyMyPrs, myLogin, prSort, pin]);

  const hiddenPrsCount = useMemo(
    () => openPrsBase.filter((pr) => dismissedPrs.has(`${pr.repo}#${pr.number}`)).length,
    [openPrsBase, dismissedPrs]
  );

  const unfilteredPrs = useMemo(
    () =>
      showHiddenPrs
        ? openPrsBase
        : openPrsBase.filter((pr) => !dismissedPrs.has(`${pr.repo}#${pr.number}`)),
    [openPrsBase, dismissedPrs, showHiddenPrs]
  );

  const openPrs = useMemo(
    () => (ciFilter ? unfilteredPrs.filter((pr) => ciBucket(pr.ciStatus) === ciFilter) : unfilteredPrs),
    [unfilteredPrs, ciFilter]
  );

  const hasEngineRepos = snapshot?.repos.some((repo) => repo.group === "engines" && matchesOwner(repo.fullName));
  const narrowingViewOptions = Number(Boolean(hideWasm && hasEngineRepos)) + Number(hideDraftPrs);
  const prFiltersActive = Boolean(narrowingViewOptions || ciFilter || searchLower || (onlyMyPrs && myLogin));

  const clearPrFilters = () => {
    setHideWasm(false);
    setHideDraftPrs(false);
    setOnlyMyPrs(false);
    setCiFilter(null);
    setSearch("");
  };

  const hideSelectedPrs = () => {
    const keys = snapshot?.openPrs
      .filter((pr) => selectedPrUrls.has(pr.url))
      .map((pr) => `${pr.repo}#${pr.number}`)
      .filter((key) => !dismissedPrs.has(key)) ?? [];
    keys.forEach(dismissPr);
    setSelectedPrUrls(new Set());
    if (keys.length > 0) pushToast("ok", `Hidden PRs: ${keys.length}`, () => keys.forEach(restorePr));
  };

  const prStackGroups = useMemo(() => groupPrSeries(buildPrStackGroups(openPrs)), [openPrs]);

  const setPrSelected = (url: string, checked: boolean) => {
    setSelectedPrUrls((previous) => {
      const next = new Set(previous);
      if (checked) next.add(url);
      else next.delete(url);
      return next;
    });
  };

  const copySelectedPrLinks = async () => {
    if (selectedPrUrls.size === 0) return;
    try {
      await navigator.clipboard.writeText([...selectedPrUrls].join("\n"));
      pushToast("ok", `Copied to clipboard (${selectedPrUrls.size})`);
    } catch {
      pushToast("err", "Could not copy links to the clipboard.");
    }
  };

  const triggerRefresh = async () => {
    setBusyAction((p) => ({ ...p, refresh: true }));
    try {
      const res = await apiPost("/api/refresh");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as DashboardSnapshot;
      setSnapshot(data);
    } catch (e) {
      pushToast("err", `Refresh: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusyAction((p) => ({ ...p, refresh: false }));
    }
  };

  const runAction = async (
    repoFullName: string,
    runId: number,
    action: "rerun-failed" | "rerun-all" | "cancel",
    label: string,
    confirmText?: string
  ) => {
    if (confirmText && !window.confirm(confirmText)) return;
    const key = `${action}:${repoFullName}:${runId}`;
    setBusyAction((p) => ({ ...p, [key]: true }));
    try {
      const res = await apiPost(`/api/runs/${encodeRepoPath(repoFullName)}/${runId}/${action}`);
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const shortName = shortRepoName(repoFullName.split("/")[1] ?? repoFullName);
      pushToast("ok", `${label} (${shortName} #${runId})`);
    } catch (e) {
      pushToast("err", `Action failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusyAction((p) => ({ ...p, [key]: false }));
    }
  };

  const markPrReadyForReview = async (pr: OpenPrItem, key: string) => {
    setBusyAction((prev) => ({ ...prev, [key]: true }));
    const ref = `${shortRepoName(pr.repo)} #${pr.number}`;
    try {
      const res = await apiPost(`/api/prs/${encodeRepoPath(pr.repoFullName)}/${pr.number}/ready`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          openPrs: prev.openPrs.map((item) =>
            item.repoFullName === pr.repoFullName && item.number === pr.number && item.draft
              ? { ...item, draft: false }
              : item
          ),
        };
      });
      pushToast("ok", `${ref} is ready for review`);
    } catch (e) {
      pushToast(
        "err",
        `Could not mark ${ref} as ready for review. ${e instanceof Error ? e.message : e}`
      );
    } finally {
      setBusyAction((prev) => ({ ...prev, [key]: false }));
    }
  };

  const approvePrRuns = async (pr: OpenPrItem) => {
    const workflows = pr.approvalRuns.map((r) => r.workflowName + " (#" + r.id + ")").join("\n");
    if (!window.confirm("Approve workflows for " + pr.repoFullName + " #" + pr.number +
      " by @" + pr.author + "?\n" + pr.headRef + " → " + pr.baseRef + "\n\n" + workflows +
      "\n\nThis may execute untrusted code on your runners. Approve only after reviewing the changes.")) return;
    const key = `approve:${pr.repoFullName}#${pr.number}`;
    setBusyAction((p) => ({ ...p, [key]: true }));
    let okCount = 0;
    let errMsg: string | null = null;
    for (const r of pr.approvalRuns) {
      try {
        const res = await apiPost(`/api/runs/${encodeRepoPath(pr.repoFullName)}/${r.id}/approve`, { confirmedRunId: r.id });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.ok) okCount++;
        else errMsg = body.error ?? `HTTP ${res.status}`;
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
    }
    setBusyAction((p) => ({ ...p, [key]: false }));
    if (okCount > 0) {
      pushToast(
        "ok",
        `Approved ${okCount}/${pr.approvalRuns.length} workflows (${shortRepoName(pr.repo)}#${pr.number})`
      );
    } else if (errMsg) {
      pushToast("err", `Approve: ${errMsg}`);
    }
  };

  const rerunAllVisibleFailed = async () => {
    const targets = failedRuns.filter(
      (r) => !r.isSuperseded && !dismissedRuns.has(`${r.repo}:${r.id}`)
    );
    if (targets.length === 0) return;
    if (!window.confirm(`Rerun failed jobs for ${targets.length} runs?`)) return;

    setBusyAction((p) => ({ ...p, bulkRerun: true }));
    let okCount = 0;
    let errCount = 0;
    for (const run of targets) {
      try {
        const res = await apiPost(
          `/api/runs/${encodeRepoPath(run.repoFullName)}/${run.id}/rerun-failed`
        );
        if (res.ok) okCount++;
        else errCount++;
      } catch {
        errCount++;
      }
    }
    setBusyAction((p) => ({ ...p, bulkRerun: false }));
    pushToast(
      errCount === 0 ? "ok" : "err",
      `Reran ${okCount}/${targets.length} runs${errCount > 0 ? ` (${errCount} errors)` : ""}.`
    );
  };

  const openLogs = async (repoFullName: string, jobId: number, title: string, htmlUrl: string) => {
    logAbortRef.current?.abort();
    const controller = new AbortController();
    logAbortRef.current = controller;

    setLogDrawer({ repo: repoFullName, jobId, title, htmlUrl, loading: true, logs: "", error: null });
    try {
      const res = await request(`/api/jobs/${encodeRepoPath(repoFullName)}/${jobId}/logs`, {
        signal: controller.signal,
      });
      const body = (await res.json()) as { logs?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setLogDrawer((prev) =>
        prev && prev.jobId === jobId
          ? { ...prev, loading: false, logs: body.logs ?? "(empty log)" }
          : prev
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setLogDrawer((prev) =>
        prev && prev.jobId === jobId
          ? { ...prev, loading: false, error: e instanceof Error ? e.message : String(e) }
          : prev
      );
    }
  };

  const renderRunningJob = (job: JobItem) => {
    const elapsedMs = Math.max(0, nowMs - new Date(job.startedAt ?? job.createdAt).getTime());
    const pct = job.startedAt && job.estimatedDurationMs
      ? Math.min(100, Math.round((elapsedMs / job.estimatedDurationMs) * 100))
      : null;
    const cancelKey = `cancel:${job.repoFullName}:${job.runId}`;

    return (
      <div key={job.id} className="item-row activity-job">
        <div className="row-top">
          <div className="row-main">
            <a
              href={job.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="primary-title truncate"
              title={`${job.workflowName} / ${job.jobName}`}
            >
              {job.jobName || job.workflowName}
            </a>
            {job.slowWarning && (
              <span
                className="radar-tag cache_miss"
                title={
                  job.slowWarning.slowStepName
                    ? `Slow step: ${job.slowWarning.slowStepName} (${job.slowWarning.ratio}× p50)`
                    : `Above median (${job.slowWarning.ratio}× p50)`
                }
              >
                {job.slowWarning.ratio}× p50
              </span>
            )}
          </div>
          <div className="row-actions">
            <span
              className="timer run"
              title={job.estimatedDurationMs ? `Median job duration: ~${formatDuration(job.estimatedDurationMs)}` : undefined}
            >
              {formatDuration(elapsedMs)}
            </span>
            <a
              href={job.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="action-btn ghost hover-only"
              title="Open on GitHub"
            >
              <ExternalLink size={11} />
            </a>
            <button
              className="action-btn danger-ghost hover-only"
              disabled={!canWrite || busyAction[cancelKey]}
              onClick={() =>
                runAction(
                  job.repoFullName,
                  job.runId,
                  "cancel",
                  "Run canceled",
                  `Cancel the entire workflow run “${job.workflowName}” (#${job.runNumber}) in ${job.repo}?`
                )
              }
              title="Cancel entire workflow run"
            >
              <Square size={10} />
            </button>
          </div>
        </div>

        <div className="row-top">
          <div className="row-main">
            {job.runnerName && (
              <span className="muted-text mono" title={job.runnerName}>
                {shortRunnerName(job.runnerName)}
              </span>
            )}
            {job.currentStep && (
              <span className="muted-text truncate" title={job.currentStep}>
                · {job.totalSteps > 0 ? `${job.completedSteps + 1}/${job.totalSteps} ` : ""}
                {job.currentStep}
              </span>
            )}
          </div>
          {job.estimatedDurationMs && job.startedAt ? (
            <span className="job-eta">
              {elapsedMs < job.estimatedDurationMs
                ? "Remaining ~" + formatDuration(job.estimatedDurationMs - elapsedMs)
                : "+" + formatShortDuration(elapsedMs - job.estimatedDurationMs) + " above median"}
            </span>
          ) : null}
        </div>

        {pct !== null && (
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
    );
  };

  const renderQueuedJob = (job: JobItem) => {
    const wait = Math.max(0, nowMs - Date.parse(job.createdAt));
    const key = "cancel:" + job.repoFullName + ":" + job.runId;
    return (
      <div className="item-row activity-job" key={job.id}>
        <div className="row-top">
          <a className="primary-title truncate" href={job.htmlUrl} target="_blank" rel="noreferrer"
            title={job.workflowName + " / " + job.jobName}>{job.jobName || job.workflowName}</a>
          <span className={"timer " + (wait > 900000 ? "queue-long" : "queue")}>
            Waiting {formatShortDuration(wait)}
          </span>
        </div>
        <div className="row-top">
          <span className="muted-text truncate" title={job.labels.join(", ")}>
            {queueHint(job, snapshot?.runners ?? [])}
            {job.labels.length > 0 && " · " + job.labels.join(", ")}
          </span>
          <button className="action-btn danger-ghost hover-only" disabled={!canWrite || busyAction[key]}
            title={"Cancel entire workflow " + job.workflowName + " #" + job.runNumber}
            onClick={() => runAction(job.repoFullName, job.runId, "cancel", "Run canceled",
              "Cancel the entire workflow “" + job.workflowName + "” (#" + job.runNumber + ") in " + job.repo + "?")}>
            <Square size={10} />
          </button>
        </div>
      </div>
    );
  };

  const renderActivity = ([key, jobs]: [string, JobItem[]], queued: boolean) => {
    const first = jobs[0];
    const pr = first.pr;
    return (
      <div key={key} className="activity-group" {...relatedProps(relatedPr(first))}>
        <div className="row-top activity-head">
          <div className="row-main">
            <span className={"repo-label " + first.repoGroup}>{shortRepoName(first.repo)}</span>
            {pr && <a className="pr-link" href={pr.url} target="_blank" rel="noreferrer">#{pr.number}</a>}
            <a className="secondary-text truncate" href={pr?.url ?? first.runUrl} target="_blank"
              rel="noreferrer" title={pr?.title ?? first.headBranch}>
              {pr?.title ?? first.workflowName + " · " + first.headBranch}
            </a>
          </div>
          {pr?.previewUrl && (
            <a href={pr.previewUrl} target="_blank" rel="noreferrer" className="preview-chip">
              Preview <ExternalLink size={9} />
            </a>
          )}
          <span className="muted-text truncate">@{pr?.author ?? first.actor}</span>
        </div>
        {jobs.map(queued ? renderQueuedJob : renderRunningJob)}
      </div>
    );
  };

  const renderFailedRun = (run: FailedRunItem) => {
    const rerunFailedKey = `rerun-failed:${run.repoFullName}:${run.id}`;
    const rerunAllKey = `rerun-all:${run.repoFullName}:${run.id}`;
    const primaryFailedJob = run.failedJobs[0];
    const dismissKey = `${run.repo}:${run.id}`;
    const isHidden = dismissedRuns.has(dismissKey);

    return (
      <div
        {...relatedProps(relatedPr(run))}
        key={`${run.repo}-${run.id}`}
        className={`item-row ${run.isSuperseded || isHidden ? "superseded" : ""}`}
      >
        <div className="row-top">
          <div className="row-main">
            <span className={`repo-label ${run.repoGroup}`}>{shortRepoName(run.repo)}</span>
            <a
              href={run.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="primary-title truncate"
              title={run.workflowName}
            >
              {run.workflowName}
            </a>
            <span className="muted-text mono">#{run.runNumber}</span>
          </div>
          <div className="row-actions">
            <span className="muted-text mono">{formatRelativeTime(run.updatedAt, nowMs)}</span>
            {primaryFailedJob && (
              <button
                className="action-btn ghost"
                onClick={() =>
                  openLogs(
                    run.repoFullName,
                    primaryFailedJob.id,
                    `${run.repo} / ${primaryFailedJob.name}`,
                    primaryFailedJob.htmlUrl
                  )
                }
                title={`Logs: ${primaryFailedJob.name}`}
              >
                <FileText size={11} />
              </button>
            )}
            <button
              className="action-btn rerun"
              disabled={!canWrite || busyAction[rerunFailedKey]}
              onClick={() =>
                runAction(run.repoFullName, run.id, "rerun-failed", "Rerunning failed jobs")
              }
            >
              <RotateCcw size={10} className={busyAction[rerunFailedKey] ? "spin" : ""} />
              Rerun
            </button>
            <button
              className="action-btn ghost hover-only"
              disabled={!canWrite || busyAction[rerunAllKey]}
              onClick={() =>
                runAction(
                  run.repoFullName,
                  run.id,
                  "rerun-all",
                  "Rerunning entire workflow",
                  `Rerun ALL jobs in “${run.workflowName}” (#${run.runNumber}) in ${run.repo}?`
                )
              }
              title="Rerun all jobs"
            >
              All
            </button>
            <button
              className={`action-btn ghost ${isHidden ? "" : "hover-only"}`}
              onClick={() => {
                if (isHidden) {
                  restoreRun(dismissKey);
                  pushToast("ok", `Restored ${shortRepoName(run.repo)} #${run.runNumber}`);
                } else {
                  dismissRun(dismissKey);
                  pushToast(
                    "ok",
                    `Hidden ${shortRepoName(run.repo)} #${run.runNumber}`,
                    () => restoreRun(dismissKey)
                  );
                }
              }}
              title={isHidden ? "Restore this run" : "Hide this run"}
            >
              {isHidden ? <Eye size={11} /> : <EyeOff size={11} />}
            </button>
          </div>
        </div>

        <div className="row-top">
          <div className="row-main">
            {run.pr ? (
              <>
                <a href={run.pr.url} target="_blank" rel="noreferrer" className="pr-link">
                  #{run.pr.number}
                </a>
                <a
                  href={run.pr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="secondary-text truncate"
                  title={run.pr.title}
                >
                  {run.pr.title}
                </a>
              </>
            ) : (
              <span className="secondary-text truncate">
                <GitBranch size={10} /> {run.headBranch}
              </span>
            )}
          </div>
          <span className="muted-text">@{run.pr?.author ?? run.actor}</span>
        </div>

        {run.newerRun && (
          <a className="newer-run" href={run.newerRun.url} target="_blank" rel="noreferrer">
            {run.newerRun.conclusion === "success" ? "Newer run passed"
              : run.newerRun.conclusion === "failure" ? "Newer run also failed"
              : run.newerRun.status === "in_progress" ? "Newer run in progress"
              : run.newerRun.status !== "completed" ? "Newer run queued"
              : "Newer run · " + run.newerRun.conclusion}
            <ExternalLink size={10} />
          </a>
        )}
        {run.failedJobs.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {run.failedJobs.map((fj) => (
              <button
                key={fj.id}
                className="fail-job-btn"
                onClick={() => openLogs(run.repoFullName, fj.id, `${run.repo} / ${fj.name}`, fj.htmlUrl)}
                title="View error logs"
              >
                <XCircle size={11} style={{ flexShrink: 0 }} />
                <span className="truncate">
                  {fj.name}
                  {fj.failedStep ? ` → ${fj.failedStep}` : ""}
                </span>
              </button>
            ))}
            {primaryFailedJob && !isHidden && (
              <FailurePreview key={primaryFailedJob.id}
                url={`/api/jobs/${encodeRepoPath(run.repoFullName)}/${primaryFailedJob.id}/logs`}
                open={() => openLogs(run.repoFullName, primaryFailedJob.id,
                  run.repo + " / " + primaryFailedJob.name, primaryFailedJob.htmlUrl)}
              />
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPrItem = (
    pr: OpenPrItem,
    { depth = 0, hideBase = false, hideRepo = false }: { depth?: number; hideBase?: boolean; hideRepo?: boolean } = {}
  ) => {
    const dismissKey = `${pr.repo}#${pr.number}`;
    const isHidden = dismissedPrs.has(dismissKey);
    const isSelected = selectedPrUrls.has(pr.url);
    const showBase = !hideBase && pr.baseRef !== "master" && pr.baseRef !== "main";
    const repoLabel = shortRepoName(pr.repo);
    const readyKey = `ready:${pr.repoFullName}#${pr.number}`;
    const failedRun = pr.failedRuns[0];
    const showProgress = ciBucket(pr.ciStatus) === "active" || pr.ciStatus === "failing";

    return (
      <div
        key={pr.url}
        {...relatedProps(prKey(pr.repoFullName, pr.number))}
        data-row={pr.url}
        data-ci={pr.ciStatus}
        className={`pr-row ${depth > 0 ? "nested" : ""} ${hideRepo ? "short-ref" : ""} ${isHidden ? "is-hidden" : ""} ${isSelected ? "selected" : ""}`}
        style={depth > 0 ? ({ "--depth": Math.min(depth, 4) } as CSSProperties) : undefined}
      >
        <div className="pr-lead">
          <span className="pr-status" role="img" aria-label={ciDescription(pr)} title={ciDescription(pr)}>
            <CiIcon status={pr.ciStatus} />
          </span>
          <label className="pr-select" title="Select">
            <input
              type="checkbox"
              aria-label={`Select PR ${pr.repoFullName} #${pr.number}`}
              checked={isSelected}
              onChange={(event) => setPrSelected(pr.url, event.target.checked)}
            />
          </label>
        </div>

        <span className="pr-ref mono" title={`${pr.repoFullName}#${pr.number}`}>
          {!hideRepo && <span className="truncate">{repoLabel}</span>}
          <span className="pr-number">#{pr.number}</span>
        </span>

        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className={`pr-title truncate ${pr.draft ? "draft" : ""}`}
          title={prDetails(pr)}
        >
          {pr.title}
        </a>

        <div className="pr-side">
          {showBase && (
            <span className="pr-base truncate mono" title={`Base branch: ${pr.baseRef}`}>
              → {pr.baseRef}
            </span>
          )}
          {pr.draft && (
            <button
              type="button"
              className="pr-draft"
              title="Draft. Mark as ready for review"
              aria-label={`Mark ${repoLabel} #${pr.number} as ready for review`}
              disabled={!canWrite || busyAction[readyKey]}
              onClick={() => void markPrReadyForReview(pr, readyKey)}
            >
              <span>Draft</span>
              <span>Ready?</span>
            </button>
          )}
          {showProgress && pr.totalWorkflows > 0 && (
            <span className={`pr-progress mono ${pr.ciStatus}`} title={ciDescription(pr)}>
              {pr.passedWorkflows}/{pr.totalWorkflows}
            </span>
          )}
          {pr.approvalRuns.length > 0 && (
            <button
              type="button"
              className="pr-action approve"
              disabled={!canWrite || busyAction[`approve:${pr.repoFullName}#${pr.number}`]}
              onClick={() => approvePrRuns(pr)}
              title="Approve workflows for this PR"
            >
              Approve
            </button>
          )}
          {failedRun && (
            <button
              type="button"
              className="pr-action rerun"
              disabled={!canWrite || busyAction[`rerun-failed:${pr.repoFullName}:${failedRun.id}`]}
              onClick={() =>
                runAction(pr.repoFullName, failedRun.id, "rerun-failed", `Reran ${failedRun.workflowName}`)
              }
              title={`Rerun: ${failedRun.workflowName}`}
            >
              <RotateCcw size={11} aria-hidden="true" /> Rerun
            </button>
          )}
          {pr.previewUrl && (
            <a href={pr.previewUrl} target="_blank" rel="noreferrer" className="pr-preview" title={pr.previewUrl}>
              Preview
            </a>
          )}
          <button
            type="button"
            className="pr-pin"
            aria-pressed={pin === prKey(pr.repoFullName, pr.number)}
            title={pin ? "Unpin PR" : "Pin PR across all columns"}
            aria-label={(pin ? "Unpin " : "Pin ") + repoLabel + " #" + pr.number}
            onClick={() => togglePin(pr)}
          >
            <Pin size={13} aria-hidden="true" />
          </button>
          {!(onlyMyPrs && myLogin) && (
            <span className="pr-avatar" role="img" aria-label={`Author: ${pr.author}`} title={pr.author}>
              {pr.author.slice(0, 1).toUpperCase()}
              {pr.authorAvatar && <img src={pr.authorAvatar} alt="" loading="lazy" />}
            </span>
          )}
        </div>

        <div className="pr-end">
          <time
            className="pr-age mono"
            dateTime={pr.updatedAt}
            title={`Last updated: ${new Date(pr.updatedAt).toLocaleString("en-US")}`}
          >
            {formatRelativeTime(pr.updatedAt, nowMs)}
          </time>
          <button
            type="button"
            className="pr-hide"
            onClick={() => {
              if (isHidden) {
                restorePr(dismissKey);
                pushToast("ok", `Restored PR ${repoLabel} #${pr.number}`);
              } else {
                dismissPr(dismissKey);
                pushToast("ok", `Hidden PR ${repoLabel} #${pr.number}`, () => restorePr(dismissKey));
              }
            }}
            title={isHidden ? "Restore PR" : "Hide PR"}
            aria-label={`${isHidden ? "Restore" : "Hide"} PR ${repoLabel} #${pr.number}`}
          >
            {isHidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>
    );
  };

  const renderPrStackNode = (node: PrStackNode, depth = 0, nested = false) => (
    <div key={node.pr.url} className={depth === 0 && node.children.length > 0 ? "pr-group" : undefined}>
      {renderPrItem(node.pr, { depth, hideBase: nested, hideRepo: nested })}
      {node.children.map((child) => renderPrStackNode(child, depth + 1, true))}
    </div>
  );

  const renderPrSeries = (key: string, prs: OpenPrItem[]) => {
    const expanded = expandedSeries.has(key);
    const selectedCount = prs.filter((pr) => selectedPrUrls.has(pr.url)).length;
    const newest = prs.reduce((a, b) => (Date.parse(b.updatedAt) > Date.parse(a.updatedAt) ? b : a));
    const worst = prs.reduce((a, b) => (CI_RANK[b.ciStatus] < CI_RANK[a.ciStatus] ? b : a));
    const Chevron = expanded ? ChevronDown : ChevronRight;

    return (
      <div key={key} className="pr-group">
        <div data-row={key} data-ci={worst.ciStatus} className={`pr-row series ${selectedCount === prs.length ? "selected" : ""} ${selectedCount > 0 ? "partial" : ""}`}>
          <div className="pr-lead">
            <span className="pr-status" role="img" aria-label={ciDescription(worst)} title={ciDescription(worst)}>
              <CiIcon status={worst.ciStatus} />
            </span>
            <label className="pr-select" title="Select group">
              <input
                type="checkbox"
                aria-label={`Select all PRs on branch ${prs[0].headRef}`}
                checked={selectedCount === prs.length}
                ref={(input) => {
                  if (input) input.indeterminate = selectedCount > 0 && selectedCount < prs.length;
                }}
                onChange={(event) => {
                  for (const pr of prs) setPrSelected(pr.url, event.target.checked);
                }}
              />
            </label>
          </div>
          <span className="pr-ref">
            <Chevron size={14} aria-hidden="true" />
            {prs.length} PR
            <SeriesSummary prs={prs} />
          </span>
          <button
            type="button"
            className="pr-title truncate"
            aria-expanded={expanded}
            title={`${prs[0].title}\nBranch: ${prs[0].headRef}`}
            onClick={() =>
              setExpandedSeries((previous) => {
                const next = new Set(previous);
                if (!next.delete(key)) next.add(key);
                return next;
              })
            }
          >
            {prs[0].title}
          </button>
          <div className="pr-end">
            <time className="pr-age mono" dateTime={newest.updatedAt}>
              {formatRelativeTime(newest.updatedAt, nowMs)}
            </time>
          </div>
          {!expanded && (
            <div className="pr-chips">
              {prs.map((pr) => (
                <a
                  key={pr.url}
                  {...relatedProps(prKey(pr.repoFullName, pr.number))}
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  className={`pr-chip ${pr.draft ? "draft" : ""}`}
                  title={prDetails(pr)}
                >
                  <CiIcon status={pr.ciStatus} size={12} />
                  {shortRepoName(pr.repo)}
                  <span className="pr-number mono">#{pr.number}</span>
                </a>
              ))}
            </div>
          )}
        </div>
        {expanded && prs.map((pr) => renderPrItem(pr, { depth: 1 }))}
      </div>
    );
  };

  const stale = Boolean(snapshot &&
    nowMs - Date.parse(snapshot.updatedAt) > Math.max(60_000, snapshot.pollIntervalMs * 3));
  const localRunnerRows = useMemo(() => {
    const registered = new Map(snapshot?.runners.map((runner) => [`${runner.owner}/${runner.name}`, runner]));
    return (localRunners?.containers ?? [])
      .filter((container) => ["running", "created", "restarting"].includes(container.state))
      .map((container) => {
        const runner = registered.get(`${localRunners?.organization}/${container.runnerName}`);
        const busy = !stale && connected && !runnerError && Boolean(runner?.busy);
        const starting = container.state !== "running" || (!runner?.busy && runner?.status !== "online" && /second/i.test(container.status));
        const phase = container.draining ? "draining" : starting ? "starting"
          : stale || !connected || runnerError ? "unknown" : busy ? "busy"
          : runner?.status === "online" ? "on" : runner?.status === "offline" ? "offline" : "unknown";
        const label = { draining: "Draining", starting: "Starting", busy: "Busy",
          on: "Idle", unknown: "Unconfirmed", offline: "Offline" }[phase];
        return { ...container, phase, label, job: runner?.activeJob ?? null, busy };
      })
      .sort((a, b) => a.runnerName.localeCompare(b.runnerName, undefined, { numeric: true }));
  }, [localRunners, snapshot?.runners, stale, connected, runnerError]);

  const dockerOffline = !runnerError && localRunners?.dockerOffline;
  const runnersSummary = (() => {
    if (runnerError) return "Could not refresh runners";
    if (!localRunners) return "Checking…";
    if (dockerOffline) return "Docker is offline";
    if (!localRunners.dockerAvailable) return "Docker unavailable";
    const busy = localRunnerRows.filter((runner) => runner.busy).length;
    return `Running: ${localRunners.runningCount}${busy > 0 ? `, busy: ${busy}` : ""}`;
  })();

  return (
    <div className="shell" data-compact={compact} data-reduce-motion={reduceMotion}>
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-group">
          <div className="logo">
            <img src="./favicon.svg" alt="" className="logo-img" />
            <span>CI Control</span>
          </div>
          {useScopeButtons ? (
            <div className="scope-switch" role="group" aria-label="Repository scope">
              {ownerOptions.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  className="scope-btn"
                  aria-pressed={selectedOwner === value}
                  onClick={() => updateOwnerFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <label className="owner-filter">
              Organization
              <select value={selectedOwner} onChange={(event) => updateOwnerFilter(event.target.value)}>
                {ownerOptions.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="pill-btn org-settings-trigger"
            aria-label="Settings"
            aria-haspopup="dialog"
            title="Settings"
            onClick={() => { setPoolDraft({}); setPoolMessage(""); orgSettings.current?.showModal(); }}
          >
            <Settings size={14} aria-hidden="true" />
          </button>
          {snapshot && !canWrite && <span className="menu-tag">{snapshot.access?.demo ? "Demo" : "Read-only"}</span>}
          {!connected && (
            <span className="offline-note" role="status">
              <span className="sse-dot offline" /> Connecting…
            </span>
          )}
        </div>

        <div className="topbar-search-wrap">
          <div className="search-input">
            <Search size={12} color="#71717a" />
            <input
              ref={searchInput}
              type="text"
              aria-label="Search"
              placeholder="Search repo, #PR, title, branch, author…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                setSearch("");
                e.currentTarget.blur();
              }}
            />
            {!search && <kbd title="Press / to search">/</kbd>}
            {search && (
              <button
                aria-label="Clear search"
                onClick={() => setSearch("")}
                style={{ background: "none", border: "none", padding: 0, display: "flex" }}
              >
                <X size={11} color="#71717a" />
              </button>
            )}
          </div>
        </div>

        <div className="topbar-group">
          <Menu
            title={`Local runners. ${runnersSummary}`}
            trigger={
              <>
                {dockerOffline ? (
                  <PowerOff size={14} color="var(--text-muted)" aria-label="Docker is offline" />
                ) : runnerError || localRunners?.dockerAvailable === false ? (
                  <AlertTriangle size={13} color="var(--queue)" />
                ) : busyAction.scaleRunners || !localRunners ? (
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                ) : (
                  <Server size={13} aria-hidden="true" />
                )}
                Runners
                {localRunners?.dockerAvailable && <>
                {Math.max(localRunnerRows.length, localRunners.targetCount) > 5 ? (
                  <span className="runner-count">{localRunners.runningCount} / {localRunners.capacity}</span>
                ) : <span className="runner-pips" aria-hidden="true">
                  {localRunnerRows.map((runner) => (
                    <span key={runner.id} className={`runner-pip ${runner.phase}`} />
                  ))}
                  {Array.from(
                    { length: Math.max(0, (localRunners?.targetCount ?? 0) - localRunnerRows.length) },
                    (_, i) => <span key={i} className={busyAction.scaleRunners && !localRunners?.autoDrain.enabled ? "runner-pip starting" : "runner-pip"} />
                  )}
                </span>}
                {localRunners?.autoDrain.enabled && <span className="menu-tag">Auto</span>}
                {localRunners?.fatEnabled && <span className="menu-tag">Fat</span>}
                </>}
                <ChevronDown size={12} aria-hidden="true" />
              </>
            }
          >
            <div className="menu-head">
              <strong>Local runners{!canManage && " · read-only"}</strong>
              <span>{localRunners ? localRunners.organization ?? "Set ORG_NAME in .env" : "Checking…"}</span>
            </div>
            <div className="menu-head">
              <span>{localRunners?.autoDrain.enabled ? "Auto limit" : "Runner count"}</span>
            </div>
            <div className="menu-segmented" role="group" aria-label={localRunners?.autoDrain.enabled ? "Auto limit" : "Runner count"}>
              <button
                type="button"
                aria-pressed={localRunners?.dockerAvailable && localRunners.targetCount === 0}
                disabled={!canManage || busyAction.scaleRunners || !localRunners?.dockerAvailable || (localRunners.runningCount === 0 && !localRunners.autoDrain.enabled)}
                onClick={() => scaleRunners(0)}
                title="Stop all and disable Auto after busy runners finish"
                aria-label="Stop local runners"
              >
                <Square size={11} aria-hidden="true" />
              </button>
              {Array.from({ length: localRunners?.capacity ?? 5 }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={localRunners?.targetCount === n}
                  disabled={!canManage || busyAction.scaleRunners || !localRunners?.dockerAvailable || !localRunners.organization}
                  onClick={() => scaleRunners(n)}
                  title={localRunners?.autoDrain.enabled ? `Auto limit: ${n}` : `Set runner count: ${n}. Busy runners finish first`}
                >
                  {n}
                </button>
              ))}
            </div>
            <MenuSwitch
              label="Auto"
              hint={
                localRunners?.autoDrain.enabled &&
                localRunners.autoDrain.shutdownInSec !== null &&
                localRunners.runningCount > 0
                  ? `Stopping idle runners in ${Math.ceil(localRunners.autoDrain.shutdownInSec / 60)} min`
                  : "Scale with demand and stop idle runners"
              }
              checked={Boolean(localRunners?.autoDrain.enabled)}
              disabled={!canManage || busyAction.autoDrain || !localRunners?.dockerAvailable || (!localRunners.organization && !localRunners.autoDrain.enabled)}
              onChange={() => void toggleAutoDrain()}
            />
            <MenuSwitch
              label="Fat"
              hint="Accept jobs labeled fat-operation"
              checked={Boolean(localRunners?.fatEnabled)}
              disabled={!canManage || busyAction.fatMode || busyAction.scaleRunners || !localRunners?.dockerAvailable}
              onChange={() => void toggleFatMode()}
            />
            <div className="runner-list">
              <div className="menu-head" role="status">
                <span>{runnersSummary}</span>
              </div>
              {localRunners && localRunners.totalCpuPercent !== null && (
                <div className="resource-row">
                  CPU
                  <meter aria-label="CPU" max={100} value={localRunners.totalCpuPercent} />
                  <span>{Math.round(localRunners.totalCpuPercent)}%</span>
                </div>
              )}
              {localRunners && localRunners.totalMemUsedMiB !== null && (
                <div className="resource-row">
                  RAM
                  {localRunners.totalMemLimitMiB ? (
                    <meter aria-label="RAM" max={localRunners.totalMemLimitMiB} value={localRunners.totalMemUsedMiB} />
                  ) : <span />}
                  <span>{(localRunners.totalMemUsedMiB / 1024).toFixed(1)} GiB</span>
                </div>
              )}
              {localRunnerRows.map((runner) => (
                <div key={runner.id} className="runner-line" title={runner.name + " · " + runner.label}>
                  <span className={`runner-pip ${runner.phase}`} aria-hidden="true" />
                  <span className="mono">{runner.runnerName.match(/\d+$/)?.[0]}</span>
                  {runner.job ? (
                    <a href={runner.job.htmlUrl} target="_blank" rel="noreferrer" className="truncate" title={runner.job.jobName}>
                      {shortRepoName(runner.job.repo)} · {runner.job.jobName}
                    </a>
                  ) : (
                    <span className="truncate">{runner.label}</span>
                  )}
                  {runner.job && runner.phase !== "busy" && <span className="runner-draining">{runner.draining ? "draining" : runner.label}</span>}
                </div>
              ))}
            </div>
          </Menu>

          <button
            className="pill-btn radar-trigger"
            onClick={() => setRadarOpen(true)}
            title="CI Performance, Cache Miss & Regression Radar"
          >
            <Gauge size={11} /> Radar
            {snapshot && snapshot.perfAlertCount > 0 && <span className="menu-count">{snapshot.perfAlertCount}</span>}
          </button>

          <button
            type="button"
            className={"pill-btn sync-button" + (stale ? " stale" : "")}
            disabled={busyAction.refresh || snapshot?.polling}
            onClick={triggerRefresh}
            aria-label={stale ? "Refresh stale data" : "Refresh"}
            title={
              snapshot?.rateLimit
                ? `Refresh · last update: ${formatRelativeTime(snapshot.updatedAt, nowMs)}\nGitHub API quota: ${snapshot.rateLimit.remaining}/${snapshot.rateLimit.limit}, reset ${new Date(snapshot.rateLimit.resetAt).toLocaleTimeString("en-US")}`
                : "Refresh"
            }
          >
            {connected && snapshot && (
              <span>{stale ? "Stale" : formatRelativeTime(snapshot.updatedAt, nowMs)}</span>
            )}
            <RefreshCw size={14} aria-hidden="true" className={busyAction.refresh || snapshot?.polling ? "spin" : ""} />
          </button>
        </div>
      </header>

      <dialog ref={orgSettings} className="org-settings" aria-labelledby="org-settings-title">
        <div className="settings-title">
          <h1 id="org-settings-title">Settings</h1>
          <button type="button" className="pill-btn" onClick={() => orgSettings.current?.close()}>Done</button>
        </div>
        <div className="settings-grid">
          <section>
            <h2>Local runners</h2>
            <p>{localRunners ? (localRunners.dockerOffline ? "Docker is offline" : runnersSummary) : "Checking?"} ? {localRunners?.autoDrain.enabled ? "Auto" : "Manual"}</p>
            <form onSubmit={event => { event.preventDefault(); void savePool(); }}
              onChange={() => setPoolMessage("")}>
              <fieldset disabled={!canManage || !localRunners || busyAction.settings}>
                <label>Maximum runners
                  <input type="number" min="1" max="12" required
                    value={poolDraft.capacity ?? localRunners?.capacity ?? ""}
                    onChange={event => setPoolDraft({ ...poolDraft, capacity: event.target.value })} />
                </label>
                <p>1?12 in manual and Auto modes. Busy runners finish their jobs before stopping.</p>
                <label>Auto idle timeout (min)
                  <input type="number" min="1" max="60" required
                    value={poolDraft.idleMinutes ?? localRunners?.autoDrain.idleMinutes ?? ""}
                    onChange={event => setPoolDraft({ ...poolDraft, idleMinutes: event.target.value })} />
                </label>
                <p>Auto stops spare runners after 1?60 minutes of inactivity.</p>
                {canManage && <button className="pill-btn" disabled={!Object.keys(poolDraft).length} type="submit">
                  {busyAction.settings ? "Saving?" : "Save runner settings"}
                </button>}
              </fieldset>
              {!canManage && <p>{snapshot?.access?.demo ? "Runner settings are read-only in the demo." : "Read-only. Runner management requires CI_ALLOW_RUNNERS=true on the server."}</p>}
              <div role="status">{poolMessage}</div>
            </form>
          </section>
          <section>
            <h2>Dashboard</h2>
            <p>Changes are saved in this browser.</p>
            <label><input type="checkbox" checked={compact} onChange={event => setCompact(event.target.checked)} />Compact pull request rows</label>
            <label><input type="checkbox" checked={reduceMotion} onChange={event => setReduceMotion(event.target.checked)} />Reduce motion</label>
            <h2>Visible organizations</h2>
            {organizations.length > 0 ? (
              <ul className="org-settings-list">
                {organizations.map((org) => (
                  <li key={org}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!hiddenOrganizations.has(org.toLowerCase())}
                        onChange={(event) => toggleOrganization(org, event.target.checked)}
                      />
                      {org}
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No GitHub organizations found.</p>
            )}
          </section>
        </div>
      </dialog>

      {snapshot?.authSource === "none" && !snapshot.access?.demo ? (
        <section className="connect-guide" aria-label="Connect GitHub">
          <strong>Connect GitHub</strong>
          <span>Run <code>gh auth login</code> in a terminal, then return here.</span>
          <button type="button" className="pill-btn" disabled={busyAction.refresh} onClick={triggerRefresh}>
            Check connection
          </button>
          <a href="https://github.com/Hiosdra/ci-control#connect-github" target="_blank" rel="noreferrer">Setup guide</a>
        </section>
      ) : snapshot?.lastError && (
        <div className="error-bar">
          <AlertTriangle size={13} />
          <span className="truncate">{snapshot.lastError}</span>
        </div>
      )}

      {pinnedPr && (
        <div className="pin-bar">
          <Pin size={13} aria-hidden="true" />
          <strong>{shortRepoName(pinnedPr.repo)} #{pinnedPr.number}</strong>
          <span className="truncate">{pinnedPr.title}</span>
          <button type="button" className="pill-btn" onClick={() => setPinned(null)}>
            <X size={12} /> Unpin
          </button>
        </div>
      )}

      <nav className="mobile-jump" aria-label="Dashboard sections">
        {([
          ["pulls", "PR", openPrs.length],
          ["running", "Active", activeJobs.length],
          ["queue", "Queue", queuedJobs.length],
          ["failures", "Errors", failedRuns.length],
        ] as const).map(([id, label, count]) => (
          <button key={id} onClick={() => {
            const section = document.getElementById(id);
            section?.focus({ preventScroll: true });
            section?.scrollIntoView({ block: "start" });
          }}>
            {label} <span>{count}</span>
          </button>
        ))}
      </nav>

      {/* 3-Column Seamless Workspace: 1. Open PRs | 2. Running + Queue | 3. Failed Runs */}
      <main
        className={`workspace ${failedRuns.length === 0 ? "no-failures" : ""} ${
          failedRuns.length + activeJobs.length + queuedJobs.length === 0 ? "idle" : ""
        }`}
      >
        {/* Column 1: Open PRs (Full height) */}
        <section id="pulls" tabIndex={-1} className="col">
          {selectedPrUrls.size > 0 ? (
            <div className="pane-header pr-pane-header selecting">
              <div className="pane-title">
                <button
                  type="button"
                  className="pill-btn icon-btn"
                  aria-label="Clear selection"
                  title="Clear selection (Esc)"
                  onClick={() => setSelectedPrUrls(new Set())}
                >
                  <X size={14} aria-hidden="true" />
                </button>
                <span role="status">Selected: {selectedPrUrls.size}</span>
              </div>
              <div className="pane-controls">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setSelectedPrUrls((previous) => new Set([...previous, ...openPrs.map((pr) => pr.url)]))}
                >
                  Select all
                </button>
                <button type="button" className="pill-btn" onClick={hideSelectedPrs}>
                  <EyeOff size={13} aria-hidden="true" /> Hide
                </button>
                <button type="button" className="action-btn primary" onClick={() => void copySelectedPrLinks()}>
                  <Copy size={13} aria-hidden="true" /> Copy links
                </button>
              </div>
            </div>
          ) : (
            <div className="pane-header pr-pane-header">
              <div className="pane-title">
                <span>Pull requests</span>
                <span className="pane-count">{openPrs.length}</span>
              </div>
              <div className="scope-switch" role="group" aria-label="PR author">
                <button
                  type="button"
                  className="scope-btn"
                  aria-pressed={onlyMyPrs && Boolean(myLogin)}
                  disabled={!myLogin}
                  title={myLogin ? `PRs by ${myLogin}` : "Loading…"}
                  onClick={() => setOnlyMyPrs(true)}
                >
                  Mine
                </button>
                <button
                  type="button"
                  className="scope-btn"
                  aria-pressed={!(onlyMyPrs && myLogin)}
                  onClick={() => setOnlyMyPrs(false)}
                >
                  All
                </button>
              </div>
              <div className="pane-controls">
                {CI_BUCKETS.map(({ bucket, status, label }) => {
                  const count = unfilteredPrs.filter((pr) => ciBucket(pr.ciStatus) === bucket).length;
                  if (count === 0 && ciFilter !== bucket) return null;
                  return (
                    <button
                      key={bucket}
                      type="button"
                      className="ci-filter"
                      aria-pressed={ciFilter === bucket}
                      aria-label={`${label}: ${count}`}
                      title={ciFilter === bucket ? "Show all statuses" : `${label}. Click to filter`}
                      onClick={() => setCiFilter(ciFilter === bucket ? null : bucket)}
                    >
                      <CiIcon status={status} size={13} />
                      {count}
                    </button>
                  );
                })}
                <Menu
                  title="PR list options"
                  className={narrowingViewOptions > 0 ? "active" : ""}
                  trigger={
                    <>
                      <SlidersHorizontal size={13} aria-hidden="true" /> View
                      {narrowingViewOptions > 0 && <span className="menu-count">{narrowingViewOptions}</span>}
                    </>
                  }
                >
                  <div className="menu-head">
                    <strong>Sort</strong>
                  </div>
                  <div className="menu-segmented" role="group" aria-label="Sort PRs">
                    <button type="button" aria-pressed={prSort === "updated"} onClick={() => setPrSort("updated")}>
                      Latest
                    </button>
                    <button type="button" aria-pressed={prSort === "ci"} onClick={() => setPrSort("ci")}>
                      Issues first
                    </button>
                  </div>
                  <MenuSwitch
                    label="Group related PRs"
                    hint="Stacks and shared branches across repositories"
                    checked={groupStacks}
                    onChange={setGroupStacks}
                  />
                  <MenuSwitch label="Show drafts" checked={!hideDraftPrs} onChange={(show) => setHideDraftPrs(!show)} />
                  {hasEngineRepos && (
                    <MenuSwitch label="Show engine repositories" checked={!hideWasm} onChange={(show) => setHideWasm(!show)} />
                  )}
                  {(hiddenPrsCount > 0 || showHiddenPrs) && (
                    <MenuSwitch
                      label={`Show hidden (${hiddenPrsCount})`}
                      checked={showHiddenPrs}
                      onChange={setShowHiddenPrs}
                    />
                  )}
                  {hiddenPrsCount > 0 && (
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        clearDismissedPrs();
                        setShowHiddenPrs(false);
                      }}
                    >
                      <Eye size={13} aria-hidden="true" /> Restore all hidden
                    </button>
                  )}
                </Menu>
              </div>
            </div>
          )}
          <div className="pane-body pr-list" ref={prList}>
            {openPrs.length === 0 ? (
              <div className="empty-pane">
                <GitPullRequest size={22} aria-hidden="true" />
                {!snapshot || (snapshot.polling && snapshot.openPrs.length === 0)
                  ? "Loading PRs…"
                  : prFiltersActive
                    ? "No PRs match your filters"
                    : "No open pull requests"}
                {prFiltersActive && snapshot && snapshot.openPrs.length > 0 && (
                  <button type="button" className="action-btn" onClick={clearPrFilters}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : groupStacks ? (
              prStackGroups.map((entry) =>
                entry.kind === "series" ? (
                  renderPrSeries(entry.key, entry.prs)
                ) : entry.kind === "node" ? (
                  renderPrStackNode(entry.node)
                ) : (
                  <div key={entry.key} className="pr-group">
                    <div className="pr-branch">
                      <GitBranch size={13} aria-hidden="true" />
                      <span>{shortRepoName(entry.repo)}</span>
                      <span className="mono truncate">{entry.baseRef}</span>
                    </div>
                    {entry.nodes.map((n) => renderPrStackNode(n, 1, true))}
                  </div>
                )
              )
            ) : (
              openPrs.map((pr) => renderPrItem(pr))
            )}
          </div>
        </section>

        {/* Column 2: Running (top) + PR-Grouped Queue (bottom) */}
        <div
          className={"col col-split " + (!queuedGroups.length ? "no-queue" : !activeJobs.length ? "no-active" : "")}
        >
          <section id="running" tabIndex={-1} className="pane">
            <div className="pane-header">
              <div className="pane-title">
                <Activity size={13} color="#38bdf8" />
                <span>Running</span>
                <span className={`pane-count ${activeJobs.length > 0 ? "run" : ""}`}>
                  {activeJobs.length}
                </span>
              </div>
            </div>
            <div className="pane-body">
              {activeJobs.length === 0 ? (
                <div className="empty-pane">
                  <Activity size={22} aria-hidden="true" />
                  No jobs running
                </div>
              ) : (
                activeGroups.map((group) => renderActivity(group, false))
              )}
            </div>
          </section>

          <section id="queue" tabIndex={-1} className="pane">
            <div className="pane-header">
              <div className="pane-title">
                <Clock size={13} color="#f59e0b" />
                <span>Queue</span>
                <span className={`pane-count ${queuedJobs.length > 0 ? "queue" : ""}`}>
                  {queuedJobs.length}
                </span>
              </div>
            </div>
            <div className="pane-body">
              {queuedGroups.map((group) => renderActivity(group, true))}
            </div>
          </section>
        </div>

        {/* Column 3: Failed Runs Triage (Full height) */}
        <section id="failures" tabIndex={-1} className="col">
          <div className="pane-header">
            <div className="pane-title">
              <AlertTriangle size={13} color="#f43f5e" />
              <span>Failed runs</span>
              <span className={`pane-count ${failedRuns.length > 0 ? "fail" : ""}`}>
                {failedRuns.length}
              </span>
            </div>
            <div className="pane-controls">
              <Menu title="Failed run options" className="icon-btn" trigger={<SlidersHorizontal size={13} aria-label="Failed run options" />}>
                <MenuSwitch
                  label="Show superseded"
                  hint="Include runs replaced by newer ones"
                  checked={showSuperseded}
                  onChange={setShowSuperseded}
                />
                <MenuSwitch
                  label={`Show hidden (${hiddenFailedCount})`}
                  checked={showHiddenRuns}
                  disabled={hiddenFailedCount === 0 && !showHiddenRuns}
                  onChange={setShowHiddenRuns}
                />
                {hiddenFailedCount > 0 && (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      clearDismissedRuns();
                      setShowHiddenRuns(false);
                    }}
                  >
                    <Eye size={13} aria-hidden="true" /> Restore all hidden
                  </button>
                )}
              </Menu>
              {failedRuns.filter((r) => !r.isSuperseded && !dismissedRuns.has(`${r.repo}:${r.id}`)).length > 1 && (
                <button
                  className="action-btn rerun"
                  disabled={!canWrite || busyAction.bulkRerun}
                  onClick={rerunAllVisibleFailed}
                >
                  <RotateCcw size={10} className={busyAction.bulkRerun ? "spin" : ""} />
                  Rerun (
                  {
                    failedRuns.filter(
                      (r) => !r.isSuperseded && !dismissedRuns.has(`${r.repo}:${r.id}`)
                    ).length
                  }
                  )
                </button>
              )}
            </div>
          </div>
          <div className="pane-body">
            {failedRuns.length === 0 ? (
              <div className="empty-pane">
                <CheckCircle2 size={22} aria-hidden="true" />
                {!snapshot ? "Checking CI…" : pin ? "No visible failures for this PR" : "No visible failures"}
              </div>
            ) : (
              failureGroups.map(([first, ...repeated]) => (
                <div key={first.id}>
                  {renderFailedRun(first)}
                  {repeated.length > 0 && (
                    <details className="repeated-runs">
                      <summary>Same step in other runs ({repeated.length})</summary>
                      {repeated.map(renderFailedRun)}
                    </details>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </main>

      {/* Performance & Cache Miss Radar Drawer */}
      {radarOpen && <PerfRadarDrawer onClose={() => setRadarOpen(false)} nowMs={nowMs} />}

      {/* Log Drawer */}
      {logDrawer && <LogViewerDrawer key={logDrawer.jobId} drawer={logDrawer} onClose={() => setLogDrawer(null)} />}

      {/* Toasts */}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind === "ok" ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{t.text}</span>
            {t.undo && (
              <button
                className="action-btn"
                style={{ marginLeft: 4 }}
                onClick={() => {
                  t.undo?.();
                  setToasts((prev) => prev.filter((x) => x.id !== t.id));
                }}
              >
                Undo
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
