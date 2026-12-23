import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { parseGitHubLogs, errorContext } from "./logs";

export interface LogDrawerData {
  repo: string;
  jobId: number;
  title: string;
  htmlUrl: string;
  loading: boolean;
  logs: string;
  error: string | null;
}

export function LogViewerDrawer({
  drawer,
  onClose,
}: {
  drawer: LogDrawerData;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(false);
  const [showCleanup, setShowCleanup] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"error" | "all" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const [selected, select] = useState<number | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const parsed = useMemo(() => parseGitHubLogs(drawer.logs || ""), [drawer.logs]);
  const queryLower = query.trim().toLowerCase();

  const cleanupCount = useMemo(
    () => parsed.lines.filter((l) => l.isCleanup).length,
    [parsed.lines]
  );

  const visibleLines = useMemo(() => {
    let base = showCleanup ? parsed.lines : parsed.lines.filter((l) => !l.isCleanup);

    if (onlyErrors) {
      const keepIdx = new Set<number>();
      for (let i = 0; i < base.length; i++) {
        if (base[i].kind === "error" || base[i].kind === "warn") {
          for (let j = Math.max(0, i - 2); j <= Math.min(base.length - 1, i + 2); j++) {
            keepIdx.add(j);
          }
        }
      }
      base = base.filter((_, i) => keepIdx.has(i));
    }

    if (queryLower) {
      return base.filter((l) => l.text.toLowerCase().includes(queryLower));
    }

    return base;
  }, [parsed.lines, showCleanup, onlyErrors, queryLower]);

  const errors = visibleLines.filter((line) => line.kind === "error");
  const position = Math.max(0, errors.findIndex((line) => line.index === selected));
  const current = errors[position];
  const snippet = current ? errorContext(parsed.lines, current.index) : [];
  useEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
    setCopiedKey(null);
  }, [current?.index, visibleLines]);

  const copyText = async (kind: "error" | "all") => {
    const text =
      kind === "error"
        ? [
            `Job: ${drawer.title}`,
            `URL: ${drawer.htmlUrl}`,
            "",
            "```",
            ...snippet.map((l) => l.text),
            "```",
          ].join("\n")
        : visibleLines.map((l) => (l.time ? `${l.time} ${l.text}` : l.text)).join("\n");

    try {
      setCopyFailed(false);
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <dialog ref={dialog} aria-label={drawer.title} className="drawer-backdrop" onCancel={onClose} onClick={onClose}>
      <div className="drawer log-drawer" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="drawer-header">
          <div style={{ minWidth: 0 }}>
            <div className="primary-title truncate">{drawer.title}</div>
            <a
              href={drawer.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="muted-text"
              style={{ color: "var(--run)", display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              Open full job on GitHub <ExternalLink size={11} />
            </a>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {snippet.length > 0 && (
              <button
                className="action-btn rerun"
                onClick={() => copyText("error")}
                title="Copy error with context"
              >
                {copiedKey === "error" ? <Check size={11} /> : <Sparkles size={11} />}
                {copiedKey === "error" ? "Copied" : "Copy error"}
              </button>
            )}
            <button
              className="action-btn"
              onClick={() => copyText("all")}
              disabled={drawer.loading || visibleLines.length === 0}
              title="Copy visible logs"
            >
              {copiedKey === "all" ? <Check size={11} /> : <Copy size={11} />}
              {copiedKey === "all" ? "Copied" : "Copy"}
            </button>
            <button className="action-btn" onClick={onClose}>
              <X size={12} /> Close (Esc)
            </button>
          </div>
        </div>

        {copyFailed && <div role="alert" className="error-bar">Could not copy to clipboard.</div>}
        {/* Error Summary Callout */}
        {!drawer.loading && !drawer.error && snippet.length > 0 && (
          <div className="log-error-card">
            <div className="log-error-card-head">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <AlertTriangle size={13} color="#f43f5e" />
                <strong aria-live="polite">Error {position + 1} of {errors.length}</strong>
              </span>
              <div className="error-navigation">
                <button className="pill-btn" disabled={position === 0}
                  onClick={() => select(errors[position - 1].index)}>Previous</button>
                <button className="pill-btn" onClick={() => target.current?.scrollIntoView({ block: "center" })}>
                  Line {current.index}
                </button>
                <button className="pill-btn" disabled={position + 1 >= errors.length}
                  onClick={() => select(errors[position + 1].index)}>Next</button>
              </div>
            </div>
            <div className="log-error-snippet">
              {snippet.map((l) => (
                <div
                  key={l.index}
                  className={`log-snippet-line ${l.kind === "error" ? "err" : ""}`}
                >
                  {l.text}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Toolbar */}
        <div className="log-toolbar">
          <div className="search-input" style={{ maxWidth: 280 }}>
            <Search size={12} color="#71717a" />
            <input
              type="text"
              aria-label="Search logs"
              placeholder="Search logs…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                aria-label="Clear search"
                onClick={() => setQuery("")}
                style={{ background: "none", border: "none", padding: 0, display: "flex" }}
              >
                <X size={11} color="#71717a" />
              </button>
            )}
          </div>

          <button
            className={`pill-btn ${onlyErrors ? "active-amber" : ""}`}
            onClick={() => setOnlyErrors(!onlyErrors)}
          >
            Errors and warnings
          </button>

          <button
            className={`pill-btn ${showTimestamps ? "active" : ""}`}
            onClick={() => setShowTimestamps(!showTimestamps)}
          >
            Timestamps
          </button>

          {cleanupCount > 0 && (
            <button
              className={`pill-btn ${showCleanup ? "active" : ""}`}
              onClick={() => setShowCleanup(!showCleanup)}
              title="Post job cleanup (Git and credentials cleanup)"
            >
              {showCleanup ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              Post cleanup ({cleanupCount})
            </button>
          )}

          <span className="muted-text mono" style={{ marginLeft: "auto" }}>
            {visibleLines.length} lines
          </span>
        </div>

        {/* Log Content */}
        <div className="log-viewport">
          {drawer.loading && (
            <div className="empty-pane">Fetching the last 250 lines…</div>
          )}
          {drawer.error && <div className="error-bar">{drawer.error}</div>}
          {!drawer.loading && !drawer.error && visibleLines.length === 0 && (
            <div className="empty-pane">No matching lines.</div>
          )}
          {!drawer.loading &&
            !drawer.error &&
            visibleLines.map((line) => {
              const isCurrent = current?.index === line.index;
              return (
                <div
                  key={line.index}
                  ref={isCurrent ? target : undefined}
                  aria-current={isCurrent || undefined}
                  className={`log-row kind-${line.kind} ${line.isCleanup ? "is-cleanup" : ""}`}
                >
                  <span className="log-ln">{line.index}</span>
                  {showTimestamps && <span className="log-ts">{line.time ?? ""}</span>}
                  <span className="log-msg">
                    {line.kind === "error" && <span className="log-badge err">ERR</span>}
                    {line.kind === "warn" && <span className="log-badge warn">WARN</span>}
                    {line.kind === "command" && <span className="log-cmd-prefix">$ </span>}
                    {line.text}
                  </span>
                </div>
              );
            })}

          {!drawer.loading && !drawer.error && !showCleanup && cleanupCount > 0 && !onlyErrors && !queryLower && (
            <button className="log-cleanup-fold" onClick={() => setShowCleanup(true)}>
              <ChevronRight size={12} />
              <span>Hidden {cleanupCount} cleanup lines — click to expand</span>
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
