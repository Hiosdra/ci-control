import { isErrorLogLine } from "./utils";

interface ParsedLogLine {
  index: number;
  time: string | null;
  text: string;
  kind: "error" | "warn" | "command" | "group" | "meta" | "normal";
  isCleanup: boolean;
}

const TS_RE = /^(\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})\.\d+Z)\s?(.*)$/;

export function parseGitHubLogs(raw: string): {
  lines: ParsedLogLine[];
  cleanupStartIdx: number;
  firstErrorIdx: number;
} {
  const rawLines = raw.split(/\r?\n/);
  const lines: ParsedLogLine[] = [];
  let inCleanup = false;
  let cleanupStartIdx = -1;
  let firstErrorIdx = -1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (i === rawLines.length - 1 && line === "") continue;

    let time: string | null = null;
    let body = line;
    const m = line.match(TS_RE);
    if (m) {
      time = m[2];
      body = m[3];
    }

    if (!inCleanup && /^Post job cleanup\.?$/i.test(body.trim())) {
      inCleanup = true;
      cleanupStartIdx = lines.length;
    }

    let kind: ParsedLogLine["kind"] = "normal";
    let cleanText = body;

    if (body.startsWith("##[error]")) {
      kind = "error";
      cleanText = body.slice("##[error]".length).trim();
    } else if (body.startsWith("##[warning]")) {
      kind = "warn";
      cleanText = body.slice("##[warning]".length).trim();
    } else if (body.startsWith("##[group]")) {
      kind = "group";
      cleanText = body.slice("##[group]".length).trim();
    } else if (body.startsWith("##[endgroup]")) {
      continue;
    } else if (body.startsWith("[command]")) {
      kind = "command";
      cleanText = body.slice("[command]".length).trim();
    } else if (body.startsWith("... (truncated")) {
      kind = "meta";
    } else if (!inCleanup && isErrorLogLine(body)) {
      kind = "error";
    } else if (!inCleanup && /\b(warn|warning|deprecated)\b/i.test(body)) {
      kind = "warn";
    }

    if (kind === "error" && !inCleanup && firstErrorIdx === -1) {
      firstErrorIdx = lines.length;
    }

    lines.push({
      index: lines.length + 1,
      time,
      text: cleanText,
      kind,
      isCleanup: inCleanup,
    });
  }

  return { lines, cleanupStartIdx, firstErrorIdx };
}

export function errorContext(lines: ParsedLogLine[], index: number) {
  const line = lines[index - 1];
  return lines.slice(Math.max(0, index - 3), index + 4)
    .filter((l) => l.isCleanup === line.isCleanup && l.text.trim());
}
