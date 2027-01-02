import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { loadDotEnv, APP_ROOT } from "./env.js";
import { loadReposConfig, settings } from "./repos.js";
import { GitHubPoller, HttpStatusError } from "./github.js";
import {
  configureAutoDrain,
  configureRunnerPool,
  MAX_LOCAL_RUNNERS,
  evaluateAutoDrain,
  getLocalRunnersStatus,
  setFatMode,
  setRunnerCount,
} from "./localRunners.js";

// Load .env before reading PORT / POLL_INTERVAL_MS / REPOS_JSON_PATH
loadDotEnv();

const PORT = Number(process.env.PORT ?? 4319);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 15000);
const DIST_DIR = path.join(APP_ROOT, "dist");

const ALLOWED_HOSTS = new Set([
  `127.0.0.1:${PORT}`,
  `localhost:${PORT}`,
  "127.0.0.1:5178",
  "localhost:5178",
]);

const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  "http://127.0.0.1:5178",
  "http://localhost:5178",
]);

const access = {
  actions: process.env.CI_ALLOW_ACTIONS === "true",
  runners: process.env.CI_ALLOW_RUNNERS === "true",
};
const view = (snapshot: ReturnType<GitHubPoller["getSnapshot"]>) => ({
  ...snapshot, access, aliases: settings.aliases, runnerPools: settings.runnerPools,
});
const repos = loadReposConfig();
const poller = new GitHubPoller(repos, POLL_INTERVAL_MS);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 16 * 1024) {
        reject(new HttpStatusError(413, "Payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T);
      } catch {
        reject(new HttpStatusError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function serveStatic(pathname: string, res: http.ServerResponse) {
  if (!fs.existsSync(DIST_DIR)) {
    sendJson(res, 404, {
      error: "Frontend not built. Run `npm run build` or open Vite at http://localhost:5178.",
    });
    return;
  }

  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: "Invalid path." });
    return;
  }

  const targetRel = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  let filePath = path.resolve(DIST_DIR, targetRel);
  const rel = path.relative(DIST_DIR, filePath);
  if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, "index.html");
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendJson(res, 500, { error: "Could not read static file." });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    // DNS-rebinding protection: validate Host header
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const hostHeader = (req.headers.host ?? "").toLowerCase();
    if (!ALLOWED_HOSTS.has(hostHeader)) {
      sendJson(res, 403, { error: "Forbidden host." });
      return;
    }

    const method = req.method ?? "GET";

    // CSRF protection for mutating requests: require custom header + allowed Origin (if sent)
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (req.headers["x-jsci"] !== "1") {
        sendJson(res, 403, { error: "Missing X-JSCI header." });
        return;
      }
      const origin = req.headers.origin;
      if (origin && !ALLOWED_ORIGINS.has(origin.toLowerCase())) {
        sendJson(res, 403, { error: "Forbidden origin." });
        return;
      }
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;

    // Health / State
    if (method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, view(poller.getSnapshot()));
      return;
    }

    // SSE Live Stream
    if (method === "GET" && pathname === "/api/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify(view(poller.getSnapshot()))}\n\n`);
      const unsub = poller.subscribe((snapshot) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(view(snapshot))}\n\n`);
        }
      });
      const keepAlive = setInterval(() => {
        if (!res.writableEnded) {
          res.write(": ping\n\n");
        }
      }, 20_000);

      res.on("close", () => {
        clearInterval(keepAlive);
        unsub();
      });
      return;
    }

    // Manual Refresh
    if (method === "POST" && pathname === "/api/refresh") {
      const snapshot = await poller.poll(true);
      sendJson(res, 200, view(snapshot));
      return;
    }

    if (method === "POST") {
      const runnerAction = pathname.startsWith("/api/local-runners/");
      if (!(runnerAction ? access.runners : access.actions)) {
        throw new HttpStatusError(403, "Writes disabled by local configuration.");
      }
    }

    const prReadyMatch = pathname.match(/^\/api\/prs\/([^/]+)\/([^/]+)\/([1-9]\d*)\/ready$/);
    if (method === "POST" && prReadyMatch) {
      const prNumber = Number(prReadyMatch[3]);
      if (!Number.isSafeInteger(prNumber)) throw new HttpStatusError(400, "Invalid PR number.");
      const repoKey = `${decodeURIComponent(prReadyMatch[1])}/${decodeURIComponent(prReadyMatch[2])}`;
      await poller.markPrReadyForReview(repoKey, prNumber);
      sendJson(res, 200, { ok: true });
      return;
    }

    // Run actions: /api/runs/:owner/:repo/:runId/(...) or legacy /api/runs/:repo/:runId/(...)
    const runActionMatch = pathname.match(
      /^\/api\/runs\/(.+)\/(\d+)\/(rerun-failed|rerun-all|cancel|approve)$/
    );
    if (method === "POST" && runActionMatch) {
      const repoKey = runActionMatch[1]
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
      const runId = Number(runActionMatch[2]);
      const action = runActionMatch[3];
      if (action === "rerun-failed") {
        await poller.rerunFailedJobs(repoKey, runId);
      } else if (action === "rerun-all") {
        await poller.rerunAllJobs(repoKey, runId);
      } else if (action === "cancel") {
        await poller.cancelRun(repoKey, runId);
      } else if (action === "approve") {
        const confirmation = await readJsonBody<{ confirmedRunId?: number }>(req);
        if (confirmation.confirmedRunId !== runId) throw new HttpStatusError(400, "Confirm the workflow run ID.");
        await poller.approveRun(repoKey, runId);
      }
      sendJson(res, 200, { ok: true, action, repo: repoKey, runId });
      return;
    }

    // Job logs: /api/jobs/:owner/:repo/:jobId/logs or legacy /api/jobs/:repo/:jobId/logs
    const jobLogsMatch = pathname.match(/^\/api\/jobs\/(.+)\/(\d+)\/logs$/);
    if (method === "GET" && jobLogsMatch) {
      const repoKey = jobLogsMatch[1]
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
      const jobId = Number(jobLogsMatch[2]);
      const logs = await poller.fetchJobLogs(repoKey, jobId);
      sendJson(res, 200, { repo: repoKey, jobId, logs });
      return;
    }

    // Performance & Cache Miss Radar
    if (method === "GET" && pathname === "/api/perf") {
      sendJson(res, 200, poller.getPerfSummary());
      return;
    }

    // Local Docker runners (myoung34/github-runner)
    if (method === "GET" && pathname === "/api/local-runners") {
      const status = await getLocalRunnersStatus();
      sendJson(res, 200, status);
      return;
    }

    if (method === "POST" && pathname === "/api/local-runners/settings") {
      const { capacity, idleMinutes } = await readJsonBody<{ capacity: number; idleMinutes: number }>(req);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_LOCAL_RUNNERS ||
          !Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 60) {
        throw new HttpStatusError(400, "Invalid runner settings.");
      }
      const state = await configureRunnerPool(capacity, idleMinutes);
      sendJson(res, 200, state);
      return;
    }

    const scaleMatch = pathname.match(/^\/api\/local-runners\/scale\/(\d+)$/);
    if (method === "POST" && scaleMatch) {
      const count = Number(scaleMatch[1]);
      const status = await setRunnerCount(count);
      setTimeout(() => void poller.poll(true), 2500);
      sendJson(res, 200, status);
      return;
    }

    if (method === "POST" && pathname === "/api/local-runners/auto-drain") {
      const body = await readJsonBody<{
        enabled?: boolean;
        maxRunners?: number;
        idleMinutes?: number;
      }>(req);
      const status = await configureAutoDrain(body);
      if (body.enabled) {
        void evaluateAutoDrain(poller.getSnapshot());
      }
      sendJson(res, 200, status);
      return;
    }

    if (method === "POST" && pathname === "/api/local-runners/fat") {
      const body = await readJsonBody<{ enabled?: boolean }>(req);
      const status = await setFatMode(Boolean(body.enabled));
      setTimeout(() => void poller.poll(true), 2500);
      sendJson(res, 200, status);
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    serveStatic(pathname, res);
  } catch (err) {
    const status = err instanceof HttpStatusError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, status, { error: message });
  }
});

poller.subscribe((snapshot) => {
  if (access.runners && !snapshot.polling) {
    void evaluateAutoDrain(snapshot);
  }
});

poller.start();

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE"
    ? `Port ${PORT} is in use. Set PORT to another port and try again.`
    : error.message);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`[CI Control] Server listening on http://127.0.0.1:${PORT}`);
  console.log(`[CI Control] Loaded ${repos.length} configured repositories`);
});

function shutdown() {
  poller.stop();
  poller.flushMetrics();
  server.closeAllConnections();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
