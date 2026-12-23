import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4320";
export default defineConfig({
  testDir: "./e2e",
  use: { baseURL, channel: process.env.CI_BROWSER || undefined },
  webServer: [
    { command: "node demo/server.mjs", url: baseURL + "/api/state" },
    {
      command: "vite preview --config demo/vite.config.mjs --base /ci-control/ --host 127.0.0.1 --port 4321 --strictPort",
      url: "http://127.0.0.1:4321/ci-control/",
    },
  ],
});
