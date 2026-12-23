import { preview } from "vite";
import { sampleData } from "./data.mjs";

// No production proxy, GitHub token lookup or Docker integration.
const server = await preview({
  configFile: false,
  envFile: false,
  preview: { host: "127.0.0.1", port: 4320, strictPort: true },
  plugins: [
    {
      name: "sample-api",
      configurePreviewServer({ middlewares }) {
        middlewares.use("/api", (req, res) => {
          const { state, local, logs, perf } = sampleData();
          const json = (value, status = 200) => {
            res.writeHead(status, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            });
            res.end(JSON.stringify(value));
          };
          if (req.method === "POST" && req.url === "/refresh")
            return json(state);
          if (req.method !== "GET")
            return json({ error: "Demo is read-only" }, 403);
          if (req.url === "/state") return json(state);
          if (req.url === "/perf") return json(perf);
          if (req.url === "/local-runners") return json(local);
          if (req.url.endsWith("/logs"))
            return json({
              logs: req.url.includes("/280/")
                ? logs
                : "##[error]Index mismatch: expected 120 records, received 117",
            });
          if (req.url !== "/stream")
            return json({ error: "Unknown route" }, 404);
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          });
          const send = () =>
            res.write("data: " + JSON.stringify(state) + "\n\n");
          send();
          const timer = setInterval(() => {
            state.updatedAt = new Date().toISOString();
            send();
          }, 15000);
          res.on("close", () => clearInterval(timer));
        });
      },
    },
  ],
});
server.printUrls();
