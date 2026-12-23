import { expect, test } from "@playwright/test";

test("static demo under a project path uses only bundled data", async ({ page }) => {
  const base = "http://127.0.0.1:4321/ci-control/";
  const unexpected: string[] = [];
  page.on("request", r => {
    if (!r.url().startsWith(base) || r.url().includes("/api/")) unexpected.push(r.url());
  });
  await page.goto(base);
  await expect(page.locator(".pr-row").first()).toBeVisible();
  await expect(page.locator(".approve").first()).toBeDisabled();
  await page.locator(".failure-preview button").first().click();
  await expect(page.locator(".log-row").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".radar-trigger").click();
  await expect(page.locator(".radar-trend").first()).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("first login transitions to an empty read-only account", async ({ page, request }) => {
  const state = await (await request.get("/api/state")).json();
  Object.assign(state, {
    access: { actions: false, runners: false }, authSource: "none", currentUser: null,
    organizations: [], openPrs: [], activeJobs: [], queuedJobs: [], failedRuns: [], repos: [], runners: [],
  });
  await page.route("**/api/stream", route => route.fulfill({
    contentType: "text/event-stream", body: "data: " + JSON.stringify(state) + "\n\n",
  }));
  await page.route("**/api/refresh", route => {
    Object.assign(state, { authSource: "gh_cli", currentUser: "new-user" });
    return route.fulfill({ json: state });
  });
  await page.goto("/");
  const guide = page.getByRole("region", { name: "Connect GitHub" });
  await expect(guide).toContainText("gh auth login");
  await guide.getByRole("button").click();
  await expect(guide).toBeHidden();
  await expect(page.getByText("Read-only", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".pr-row")).toHaveCount(0);
});
