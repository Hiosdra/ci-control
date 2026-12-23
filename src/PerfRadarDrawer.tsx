import { request } from "./transport";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, Clock, ExternalLink, Gauge, RefreshCw, Server, X } from "lucide-react";
import type { PerfRadarSummary } from "../shared/types";
import { formatDuration, formatRelativeTime, shortRepoName, shortRunnerName } from "./utils";

function Sparkline({ values, p50 }: { values: number[]; p50: number }) {
  if (values.length < 2) {
    return <span className="muted-text mono">—</span>;
  }
  const w = 92;
  const h = 22;
  const max = Math.max(...values, p50 * 1.2, 1);
  const min = 0;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * (w - 4) + 2;
      const y = h - 2 - ((v - min) / (max - min)) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const p50Y = h - 2 - ((p50 - min) / (max - min)) * (h - 4);
  const latest = values[values.length - 1];
  const stroke = latest >= p50 * 1.75 ? "#f59e0b" : "#38bdf8";

  return (
    <svg role="img" aria-label={"Durations, oldest first: " + values.map(formatDuration).join(", ")} width={w} height={h} style={{ display: "block", flexShrink: 0 }}>
      <line
        x1={0}
        x2={w}
        y1={p50Y}
        y2={p50Y}
        stroke="#737387"
        strokeDasharray="2 2"
        strokeWidth={1}
      />
      <polyline fill="none" stroke={stroke} strokeWidth={1.6} points={pts} />
      <circle cx={w - 2} cy={h - 2 - latest / max * (h - 4)} r={2} fill={stroke} />
    </svg>
  );
}

export function PerfRadarDrawer({
  onClose,
  nowMs,
}: {
  onClose: () => void;
  nowMs: number;
}) {
  const [data, setData] = useState<PerfRadarSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"alerts" | "pipelines" | "runners">("alerts");

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await request("/api/perf");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData((await res.json()) as PerfRadarSummary);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const poolScale = Math.max(2, ...(data?.runners.map((r) => r.avgRatioToP50) ?? []));
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} aria-label="Performance radar" className="drawer-backdrop" onCancel={onClose} onClick={onClose}>
      <div className="drawer radar-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Gauge size={15} color="#f59e0b" />
            <div>
              <div className="primary-title">Performance radar</div>
              <div className="muted-text">
                Successful jobs across all repositories · last 14 days
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button className="action-btn" disabled={loading} onClick={load}>
              <RefreshCw size={11} className={loading ? "spin" : ""} /> Refresh
            </button>
            <button className="action-btn" onClick={onClose}>
              <X size={12} /> Close (Esc)
            </button>
          </div>
        </div>

        {/* KPI Summary */}
        {data && (
          <div className="radar-kpis">
            <div className="radar-kpi">
              <span className="muted-text">Samples (14d)</span>
              <span className="radar-kpi-val mono">{data.totalSamples}</span>
            </div>
            <div className="radar-kpi">
              <span className="muted-text">Avg. wait</span>
              <span className="radar-kpi-val mono" style={{ color: "var(--queue)" }}>
                {formatDuration(data.avgQueueWaitMs)}
              </span>
            </div>
            <div className="radar-kpi">
              <span className="muted-text">Avg. duration</span>
              <span className="radar-kpi-val mono" style={{ color: "var(--run)" }}>
                {formatDuration(data.avgRunDurationMs)}
              </span>
            </div>
            <div className="radar-kpi">
              <span className="muted-text">Alerts (7d)</span>
              <span
                className="radar-kpi-val mono"
                style={{ color: data.alerts.length > 0 ? "var(--queue)" : "var(--pass)" }}
              >
                {data.alerts.length}
              </span>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="radar-tabs">
          <button
            className={`pill-btn ${tab === "alerts" ? "active" : ""}`}
            aria-pressed={tab === "alerts"}
            onClick={() => setTab("alerts")}
          >
            <AlertTriangle size={11} /> Alerts ({data?.alerts.length ?? 0})
          </button>
          <button
            className={`pill-btn ${tab === "pipelines" ? "active" : ""}`}
            aria-pressed={tab === "pipelines"}
            onClick={() => setTab("pipelines")}
          >
            <Clock size={11} /> Jobs ({data?.pipelines.length ?? 0})
          </button>
          <button
            className={`pill-btn ${tab === "runners" ? "active" : ""}`}
            aria-pressed={tab === "runners"}
            onClick={() => setTab("runners")}
          >
            <Server size={11} /> Pools ({data?.runners.length ?? 0})
          </button>
        </div>

        <div className="radar-body" key={tab}>
          {data && <div className="radar-caption">
            {tab === "alerts" ? "Recurring slowdowns first, then the largest delays. Each job is compared within its runner pool."
              : tab === "pipelines" ? "Recent runs from left to right. The dashed line marks the median (p50). Select a job to open its latest run."
              : "Shorter bars indicate faster pools. The 1× marker represents each job’s median across pools."}
          </div>}
          {loading && !data && <div className="empty-pane">Loading metrics…</div>}
          {error && <div className="error-bar">{error}</div>}

          {data && tab === "alerts" && (
            data.alerts.length === 0 ? (
              <div className="empty-pane">
                No alerts in the last seven days. Comparisons require three successful runs in a pool.
              </div>
            ) : (
              data.alerts.map((a) => (
                <div key={a.jobId} className="item-row">
                  <div className="radar-trend">
                    <span className={a.recentSlow >= 2 ? "repeat" : ""}>
                      {a.recentSlow >= 2 ? "Recurring" : a.recentSlow ? "Single alert" : "No recent alerts"}
                    </span>
                    <span>{a.recentSlow} of {a.recentTotal} recent runs</span>
                    <Sparkline values={a.trendMs ?? []} p50={a.p50DurationMs} />
                  </div>
                  <div className="row-top">
                    <div className="row-main">
                      <span className="repo-label" title={a.repo}>{shortRepoName(a.repo.split("/").pop()!)}</span>
                      <a
                        href={a.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="primary-title truncate"
                      >
                        {a.jobName}
                      </a>
                      {a.prNumber && <span className="pr-link">#{a.prNumber}</span>}
                      <span className={`radar-tag ${a.kind}`}>
                        {a.kind === "cache_miss" ? "Possible cache miss" : "Regression"}
                      </span>
                    </div>
                    <div className="row-actions">
                      <span className="timer queue">
                        {formatDuration(a.durationMs)} ({a.ratio}× p50)
                      </span>
                      <span className="muted-text mono">
                        {formatRelativeTime(a.completedAt, nowMs)}
                      </span>
                      <a aria-label={"Open job " + a.jobName} href={a.htmlUrl} target="_blank" rel="noreferrer" className="action-btn ghost">
                        <ExternalLink size={11} />
                      </a>
                    </div>
                  </div>
                  <div className="row-top">
                    <div className="row-main">
                      {a.slowStep ? (
                        <span className="secondary-text truncate">
                          Slow step:{" "}
                          <strong style={{ color: "#fbbf24" }}>{a.slowStep.name}</strong> (
                          {formatDuration(a.slowStep.durationMs)} vs p50{" "}
                          {formatDuration(a.slowStep.p50Ms)}, +{formatDuration(a.slowStep.deltaMs)}
                          )
                        </span>
                      ) : (
                        <span className="secondary-text">
                          Duration {formatDuration(a.durationMs)} vs p50{" "}
                          {formatDuration(a.p50DurationMs)}
                        </span>
                      )}
                    </div>
                    {a.runnerName && (
                      <span className="muted-text mono">
                        {a.runnerPool} · {shortRunnerName(a.runnerName)}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )
          )}

          {data && tab === "pipelines" && (
            data.pipelines.length === 0 ? (
              <div className="empty-pane">Collecting job data.</div>
            ) : (
              data.pipelines.map((p) => (
                <div key={`${p.repo}:${p.jobName}`} className="item-row">
                  <div className="row-top">
                    <div className="row-main">
                      <span className="repo-label">{shortRepoName(p.repo.split("/").pop()!)}</span>
                      <a className="primary-title truncate" title={p.repo + " / " + p.jobName} href={p.latestUrl} target="_blank" rel="noreferrer">{p.jobName}</a>
                      <span className="muted-text mono">n={p.sampleCount}</span>
                    </div>
                    <div className="row-actions" style={{ gap: 10 }}>
                      <Sparkline values={p.trendMs} p50={p.p50Ms} />
                      <span className="muted-text mono" title="Median (p50)">
                        p50 {formatDuration(p.p50Ms)}
                      </span>
                      <span className="muted-text mono" title="90th percentile (p90)">
                        p90 {formatDuration(p.p90Ms)}
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: p.ratioToP50 >= 1.6 ? "var(--queue)" : "var(--text-secondary)",
                        }}
                        title="Latest run against median"
                      >
                        last {formatDuration(p.latestMs)}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )
          )}

          {data && tab === "runners" && (
            data.runners.length === 0 ? (
              <div className="empty-pane">
                At least two runs of the same job are needed for a comparison.
              </div>
            ) : (
              data.runners.map((r) => (
                <div key={r.runnerName} className="item-row">
                  <div className="row-top">
                    <div className="row-main">
                      <Server size={12} color="#71717a" />
                      <span className="primary-title mono">{r.runnerName}</span>
                      <span className="muted-text mono">{r.jobCount} jobs</span>
                    </div>
                    <div className="row-actions" style={{ gap: 10 }}>
                      <span className="muted-text mono">
                        avg. {formatDuration(r.avgDurationMs)}
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          color:
                            r.avgRatioToP50 >= 1.3
                              ? "var(--queue)"
                              : r.avgRatioToP50 <= 0.9
                                ? "var(--pass)"
                                : "var(--text)",
                        }}
                        title="Average duration relative to each job’s median"
                      >
                        {r.avgRatioToP50.toFixed(2)}× p50
                      </span>
                    </div>
                  </div>
                  <div className="pool-bar" aria-hidden="true">
                    <i style={{ left: (100 / poolScale) + "%" }} />
                    <span style={{ width: r.avgRatioToP50 / poolScale * 100 + "%",
                      background: r.avgRatioToP50 > 1 ? "var(--queue)" : "var(--run)" }} />
                  </div>
                </div>
              ))
            )
          )}
        </div>
      </div>
    </dialog>
  );
}
