#!/usr/bin/env node
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createServer } from "node:http";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url)));
const help = `CI Control ${version}

  ci-control            Start the dashboard at http://127.0.0.1:4319
  ci-control --demo     Explore sample data at http://127.0.0.1:4320
  ci-control --doctor   Check your setup
  ci-control --version  Print the installed version

Set PORT to change the port. Settings live in ~/.ci-control by default.
Run gh auth login to connect GitHub. Press Ctrl+C to stop.`;
const args = process.argv.slice(2);
const mode = args[0];
if (args.length > 1 || (mode !== undefined && !["--help", "-h", "--version", "-v", "--doctor", "--demo"].includes(mode))) {
  console.error(help);
  process.exitCode = 1;
} else if (mode === "--help" || mode === "-h") {
  console.log(help);
} else if (mode === "--version" || mode === "-v") {
  console.log(version);
} else if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("CI Control requires Node.js 24 or later.");
  process.exitCode = 1;
} else {
  process.env.CI_CONTROL_HOME = resolve(process.env.CI_CONTROL_HOME || resolve(homedir(), ".ci-control"));
  if (mode !== "--demo") {
    mkdirSync(process.env.CI_CONTROL_HOME, { recursive: true, mode: 0o700 });
    process.chdir(process.env.CI_CONTROL_HOME);
  }
  if (mode === "--doctor") {
    await import("./server/doctor.js");
  } else {
    if (mode !== "--demo") (await import("./server/env.js")).loadDotEnv();
    const port = Number(process.env.PORT ?? (mode === "--demo" ? 4320 : 4319));
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error("PORT must be an integer from 1 to 65535.");
      process.exitCode = 1;
    } else if (mode === "--demo") {
      serveDemo(port);
    } else {
      await import("./server/index.js");
    }
  }
}

// Serve the same static build as GitHub Pages without loading the GitHub or Docker clients.
function serveDemo(port) {
  const types = { html: "text/html", css: "text/css", js: "text/javascript", svg: "image/svg+xml", ico: "image/x-icon" };
  createServer((req, res) => {
    const path = req.url.split("?")[0];
    const file = path === "/" ? "/index.html" : path;
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(403).end();
    if (!/^\/(index\.html|favicon\.(svg|ico)|assets\/[\w-]+\.(js|css))$/.test(file)) {
      return res.writeHead(404).end();
    }
    try {
      const data = readFileSync(new URL("./dist-demo" + file, import.meta.url));
      res.writeHead(200, { "Content-Type": types[file.split(".").at(-1)], "X-Frame-Options": "DENY" });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  }).on("error", error => {
    console.error(error.code === "EADDRINUSE" ? "Port in use. Set PORT to another port." : error.message);
    process.exitCode = 1;
  }).listen(port, "127.0.0.1", () => console.log("CI Control demo: http://127.0.0.1:" + port));
}
