import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".pr-row").first()).toBeVisible();
});

test("demo blocks writes and pins across columns", async ({
  page,
  request,
}) => {
  expect((await request.post("/api/local-runners/scale/1")).status()).toBe(403);
  await expect(page.locator(".approve").first()).toBeDisabled();
  await page.locator(".pr-row").first().hover();
  await page.locator(".pr-pin").first().click();
  await expect(page.locator(".pr-row")).toHaveCount(1);
  await expect(page.locator("#failures .item-row")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".pin-bar")).toHaveCount(0);
});

test("navigate errors, restore focus and inspect performance", async ({
  page,
}) => {
  const preview = page.getByRole("button", { name: /Expected focus on the active workspace/ });
  await preview.click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.locator(".log-row[aria-current]")).toContainText("Expected focus on the active workspace");
  await expect(drawer.locator(".log-row").filter({ hasText: "Tab order skips" })).toBeVisible();
  await drawer.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.locator(".log-row[aria-current]")).toContainText(
    "Tab order",
  );
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await page.locator(".radar-trigger").click();
  await expect(page.locator(".radar-trend").first()).toContainText("Recurring");
  await page.locator(".radar-tabs button").last().click();
  await expect(page.locator(".pool-bar")).toHaveCount(3);
});

test("mobile navigation and runner status", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".mobile-jump button").last().click();
  await expect(page.locator("#failures")).toBeInViewport();
  await page.locator(".topbar .menu-trigger").click();
  await expect(page.locator(".runner-line")).toHaveCount(3);
  await expect(page.locator(".menu-segmented button").first()).toBeDisabled();
});

test("offline Docker hides runner indicators without a warning", async ({ page }) => {
  await page.route("**/api/local-runners", async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, dockerAvailable: false, dockerOffline: true, containers: [], runningCount: 0 } });
  });
  await page.reload();
  const trigger = page.getByTitle("Local runners. Docker is offline");
  await expect(trigger.locator('[aria-label="Docker is offline"]')).toBeVisible();
  await expect(trigger.locator(".runner-pip, .menu-tag, .lucide-triangle-alert")).toHaveCount(0);
  await trigger.click();
  await expect(page.getByText("Docker is offline", { exact: true })).toBeVisible();
});

test("approval explains the risk and can be canceled", async ({ page }) => {
  await page.route("**/api/stream", async (route) => {
    const state = await (await page.request.get("/api/state")).json();
    state.access.actions = true;
    await route.fulfill({
      contentType: "text/event-stream",
      body: "data: " + JSON.stringify(state) + "\n\n",
    });
  });
  const approvals: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/approve")) approvals.push(r.url());
  });
  await page.reload();
  const prompt = page.waitForEvent("dialog");
  const click = page.locator(".approve").first().click();
  const dialog = await prompt;
  const message = dialog.message();
  await dialog.dismiss();
  await click;
  expect(message).toContain("untrusted code");
  expect(message).toContain("Northstar/Console");
  expect(approvals).toHaveLength(0);
});

test("running and queue share a single column scroll", async ({ page }) => {
  await page.route("**/api/stream", async (route) => {
    const state = await (await page.request.get("/api/state")).json();
    const baseActive = state.activeJobs[0];
    const baseQueued = state.queuedJobs[0];
    state.activeJobs = Array.from({ length: 4 }, (_, i) => ({
      ...baseActive,
      id: baseActive.id + i,
      runId: baseActive.runId + i,
      jobName: `active-job-${i + 1}`,
    }));
    state.queuedJobs = Array.from({ length: 12 }, (_, i) => ({
      ...baseQueued,
      id: baseQueued.id + i + 100,
      runId: baseQueued.runId + i + 100,
      jobName: `queued-job-${i + 1}`,
    }));
    await route.fulfill({
      contentType: "text/event-stream",
      body: "data: " + JSON.stringify(state) + "\n\n",
    });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.reload();
  await expect(page.locator("#running .activity-job")).toHaveCount(4);
  await expect(page.locator("#queue .activity-job")).toHaveCount(12);

  const metrics = await page.evaluate(() => {
    const col = document.querySelector(".col-split")!;
    const runningBody = document.querySelector("#running .pane-body")!;
    const queueBody = document.querySelector("#queue .pane-body")!;
    return {
      colScrollable: col.scrollHeight > col.clientHeight,
      runningClipped: runningBody.scrollHeight > runningBody.clientHeight,
      queueClipped: queueBody.scrollHeight > queueBody.clientHeight,
    };
  });
  expect(metrics.colScrollable).toBe(true);
  expect(metrics.runningClipped).toBe(false);
  expect(metrics.queueClipped).toBe(false);
});

if (process.env.UPDATE_DOCS === "1") {
  test("capture synthetic examples", async ({ page }) => {
    const capture = async (name: string) => {
      await page.screenshot({
        path: "docs/screenshots/" + name + ".png",
        animations: "disabled",
      });
    };
    await page.setViewportSize({ width: 1520, height: 820 });
    const preview = page.getByRole("button", { name: /Expected focus on the active workspace/ });
    await expect(preview).toBeVisible();
    await capture("overview");
    for (const mobile of [false, true]) {
      await page.setViewportSize(
        mobile ? { width: 390, height: 844 } : { width: 1200, height: 780 },
      );
      const suffix = mobile ? "-mobile" : "";
      await page.locator(".topbar .menu-trigger").click();
      await expect(page.locator(".runner-line")).toHaveCount(3);
      await capture("runners" + suffix);
      await page.keyboard.press("Escape");
      await preview.click();
      await page.getByRole("button", { name: "Next", exact: true }).click();
      await capture("logs" + suffix);
      await page.keyboard.press("Escape");
      if (!mobile) {
        await page.locator(".radar-trigger").click();
        await expect(page.locator(".radar-trend").first()).toBeVisible();
        await capture("radar");
        await page.keyboard.press("Escape");
      }
    }
  });
}

test("settings persist browser preferences and protect runner limits in the demo", async ({ page, request }) => {
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByLabel("Maximum runners")).toHaveValue("5");
  await expect(dialog).toContainText("1–12 runners");
  await expect(dialog).toContainText("1–60 minutes");
  await expect(dialog).toContainText("· Auto");
  await expect(dialog.getByLabel("Maximum runners")).toBeDisabled();
  await expect(dialog.getByLabel("Auto idle timeout")).toBeDisabled();
  await dialog.getByLabel("Compact pull request rows").check();
  await dialog.getByLabel("Reduce motion").check();
  await dialog.getByText("Done").click();
  await page.reload();
  await page.setViewportSize({ width: 375, height: 640 });
  await settings.click();
  await expect(dialog.getByLabel("Compact pull request rows")).toBeChecked();
  await expect(dialog.getByLabel("Reduce motion")).toBeChecked();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await request.post("/api/local-runners/settings", { data: { capacity: 8, idleMinutes: 10 } })).status()).toBe(403);
});
