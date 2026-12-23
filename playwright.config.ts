import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4320";
export default defineConfig({
  testDir: "./e2e",
  use: { baseURL, channel: process.env.CI_BROWSER || undefined },
  webServer: { command: "node demo/server.mjs", url: baseURL + "/api/state" },
});
