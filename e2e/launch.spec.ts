import { expect, test } from "@playwright/test";

test("saving the pool capacity updates the runner menu", async ({ page, request }) => {
  const state = await (await request.get("/api/state")).json();
  state.access = { actions: false, runners: true };
  const local = await (await request.get("/api/local-runners")).json();
  await page.route("**/api/stream", route => route.fulfill({
    contentType: "text/event-stream", body: "data: " + JSON.stringify(state) + "\n\n",
  }));
  await page.route("**/api/local-runners", route => route.fulfill({ json: local }));
  await page.route("**/api/local-runners/settings", route => {
    const data = route.request().postDataJSON();
    expect(data).toEqual({ capacity: 12, idleMinutes: 20 });
    local.capacity = data.capacity;
    local.autoDrain.idleMinutes = data.idleMinutes;
    return route.fulfill({ json: local });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Maximum runners").fill("12");
  await page.getByLabel("Auto idle timeout").fill("20");
  await page.getByText("Save runner settings").click();
  await expect(page.getByRole("dialog")).toContainText("Saved.");
  await page.getByText("Done", { exact: true }).click();
  await page.getByTitle(/^Local runners\./).click();
  await expect(page.getByRole("group", { name: "Auto limit" }).getByRole("button", { name: "12", exact: true })).toBeVisible();
});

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
