<p align="center">
  <img src="public/favicon.svg" width="64" alt="">
</p>

<h1 align="center">CI Control</h1>
<p align="center">
  <a href="https://www.npmjs.com/package/ci-control"><img alt="npm version" src="https://img.shields.io/npm/v/ci-control?logo=npm"></a>
  <a href="https://hiosdra.github.io/ci-control/demo/"><img alt="Try the live demo" src="https://img.shields.io/badge/demo-try_live-16765f"></a>
  <a href="https://github.com/Hiosdra/ci-control/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Hiosdra/ci-control/actions/workflows/ci.yml/badge.svg?branch=master"></a>
  <a href="LICENSE"><img alt="AGPL v3 only" src="https://img.shields.io/badge/license-AGPL--3.0--only-177c69"></a>
  <img alt="Windows, macOS and Linux" src="https://img.shields.io/badge/tested-Windows%20%7C%20macOS%20%7C%20Linux-31688e">
</p>
<p align="center">
  <strong>A local dashboard for GitHub Actions across repositories.</strong><br>
  Find the pull requests that need attention, see what’s waiting, and jump straight to a failing step.
</p>

<p align="center">
  <strong><a href="https://hiosdra.github.io/ci-control/demo/">Try the live demo</a></strong> ·
  <a href="https://hiosdra.github.io/ci-control/#tour">Product tour</a> ·
  <a href="https://github.com/Hiosdra/ci-control/releases/latest">Latest release</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#daily-workflow">Daily workflow</a> ·
  <a href="#logs">Logs</a> ·
  <a href="#performance-radar">Performance radar</a> ·
  <a href="#local-runners">Local runners</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#development">Development</a>
</p>

![CI Control showing pull requests, live jobs, queue times and failure previews](docs/screenshots/overview.png)

_All screenshots use a fictional organization called Northstar, with synthetic repositories, contributors, jobs and logs._

## Quick start

[Open the interactive demo](https://hiosdra.github.io/ci-control/demo/) in your browser. It runs entirely on synthetic data without a login or installation.

With [Node.js 24](https://nodejs.org/) and npm, run the prebuilt dashboard without cloning this repository.

~~~bash
npx ci-control
~~~

Open [127.0.0.1:4319](http://127.0.0.1:4319). Sign in with [GitHub CLI](https://cli.github.com/) using `gh auth login`, then select **Check connection**. Press Ctrl+C to stop the server.

To try sample data without GitHub or Docker, run `npx ci-control --demo` and open [127.0.0.1:4320](http://127.0.0.1:4320). Use `npx ci-control --doctor` to check your setup.

<details>
<summary>Run the demo from source</summary>

~~~bash
git clone https://github.com/Hiosdra/ci-control.git
cd ci-control
npm ci
npm run demo
~~~

</details>

### Take a tour

Pin the first pull request to isolate its jobs. Select the failure preview and choose **Next** to find the second diagnostic. Press **Esc** twice to close the logs and unpin the PR, then open **Radar** to compare runner pools.

<details>
<summary>Watch the 10-second walkthrough</summary>

![Pin a PR, inspect two errors and compare runner pools](docs/tour.gif)

</details>

To serve the interactive demo from a static site, run `npm run build:demo` and serve the contents of `dist-demo/`. The site bundles fictional data and runs entirely in the browser.

### Connect GitHub

If you installed from source, run these commands from the project directory.

~~~bash
gh auth login
npm start
~~~

Open [127.0.0.1:4319](http://127.0.0.1:4319). Skip the login step if GitHub CLI is already authenticated. Once the first sync completes, select an organization or account in the header.

CI Control discovers accessible organizations, their non-archived repositories, recently active personal repositories and repositories where you have open PRs. The browser remembers your selection. Use the gear next to the selector to hide organizations.

## Daily workflow

| Goal | How |
| --- | --- |
| Find blocked PRs | Choose **Mine** and select the failure or approval counter. Select it again to clear the filter. |
| Follow one PR | Hover over a PR or job to highlight related entries. Pin a PR to filter all three columns. |
| Share a group of PRs | Hover over a status icon to select individual PRs or a whole group. **Copy links** copies one URL per line. |
| Estimate time remaining | The progress bar uses the median duration of successful executions of the job. With too little history, only elapsed time appears. |
| Check a queued job | Compare its labels with registered runners. A label match alone does not guarantee assignment by GitHub. |
| Navigate on mobile | Use **PR**, **Active**, **Queue** and **Errors** to jump to pull requests, running jobs, queued jobs and failures. |

Press <kbd>/</kbd> to search. <kbd>Esc</kbd> closes the current panel, clears a selection or unpins a PR. The refresh button shows the age of the last update. **Stale** indicates that three polling intervals have elapsed without an update, with a minimum threshold of one minute.

> [!NOTE]
> **Read-only by default.** Set `CI_ALLOW_ACTIONS=true` in your local `.env` and restart to enable GitHub writes. Hiding a PR or run changes your local view. Approving, rerunning or canceling workflows and marking a PR ready for review perform real actions on GitHub.

## Logs

Failure cards show the failed step and the first diagnostic detected in the available log excerpt. Expand repeated failures to compare runs of the same step. Enable **Show superseded** in the failures menu to include runs superseded by newer ones.

1. Click a diagnostic or job name to open the log viewer.
2. Use **Previous** and **Next** to move between errors. Search narrows the results.
3. **Copy error** copies the selected error, surrounding lines and job URL. **Copy** copies the visible lines.

![Log viewer focused on a keyboard navigation error with nearby lines and error navigation](docs/screenshots/logs.png)

The viewer shows up to 250 lines from the last 512 KiB. Follow the GitHub link if the failure started earlier. Review copied logs before sharing them.

## Performance radar

Open **Radar** to investigate slow jobs across repositories. CI Control keeps up to 2,000 job records locally for up to 14 days. The radar analyzes successful jobs.

![Performance radar ranking recurring slowdowns and showing recent durations against the median](docs/screenshots/radar.png)

- **Alerts** shows up to 25 alerts from the last seven days. Jobs with at least two alerts in their last five eligible executions come first, followed by the largest delays. The count compares the same workflow and job in the same runner pool. A possible cache miss is a hint based on a slow step, not a confirmed diagnosis.
- **Jobs** shows recent durations, the median (p50) and the 90th percentile (p90). Click a job name to open its latest successful execution.
- **Pools** compares runner pools. Each duration is divided by the median for that job across pools, then averaged within the pool. A value of 0.8× means the jobs took 20% less time than their respective medians on average. Check the sample count before drawing conclusions.

## Local runners

Open **Settings → Local runners** to choose a maximum of 1–12 runners (default 5) and an Auto idle timeout of 1–60 minutes (default 5). The server saves both in `data/runner-settings.json`, even when Docker is offline. Lowering the maximum lets busy runners finish. Raising it leaves manual runners alone. Auto follows the new maximum unless you selected a lower limit in the Runners menu.

Compact pull request rows, reduced motion and organization visibility are stored per browser.

![Runner controls showing an Auto limit of four, three running containers, CPU and memory usage](docs/screenshots/runners.png)

**Only use trusted private repositories.** Restrict your runner group to approved repositories. Persistent containers and caches can carry state between jobs. Read [Security](SECURITY.md) before enabling runners.

Install Docker with Compose and use an account with permission to manage organization runners. Copy [.env.example](.env.example) to `.env` and set `ORG_NAME`, `RUNNER_GROUP` and `CI_ALLOW_RUNNERS=true`. Restart the dashboard. Stop the old pool before changing organizations.

| Control | Behavior |
| --- | --- |
| **Runner count** | Choose a number up to the configured maximum. It sets the desired count in manual mode or the upper limit in Auto mode. |
| **Auto** | Starts runners in response to the organization’s queue and releases idle capacity after a delay. |
| **Fat** | Adds or removes the `fat-operation` label without restarting containers. |
| **Stop** | Disables Auto and stops idle runners. Busy runners can finish their current jobs. |

Green dots indicate idle runners, blue dots indicate busy runners, amber dots indicate draining runners and hollow dots show unused capacity. Open the menu for job links, connection state and resource usage. When scaling down to one runner, if only runner 5 is busy, runner 5 stays online.

> [!IMPORTANT]
> The organization selector filters the dashboard. `ORG_NAME` determines which organization the local pool serves. The PowerShell script can stop busy runners immediately. Use the dashboard for graceful scale-down.

<details>
<summary>PowerShell controls</summary>

```powershell
.\runners.ps1 up 2
.\runners.ps1 status
.\runners.ps1 logs
.\runners.ps1 down
```

The same commands are available through `npm run runners:1`, `npm run runners:2`, `npm run runners:status`, `npm run runners:logs` and `npm run runners:down`.

</details>

<details>
<summary>Mobile gallery · logs and runner controls</summary>

<p align="center">
  <img src="docs/screenshots/logs-mobile.png" width="42%" alt="Navigating job errors on a phone">
  <img src="docs/screenshots/runners-mobile.png" width="42%" alt="Managing local runners on a phone">
</p>

</details>

## Configuration

GitHub CLI authentication is enough to get started. The npx command stores settings and history in `~/.ci-control` (`%USERPROFILE%\.ci-control` on Windows). Source installs use the project directory. Set `CI_CONTROL_HOME` in your shell to choose a different directory.

Place optional `.env`, `ci.local.json` and `repos.json` files in that directory. The CLI ignores configuration files in the folder you launch it from.

| Variable | Purpose |
| --- | --- |
| `CI_ALLOW_ACTIONS` | Set to `true` to allow GitHub changes. Defaults to `false`. |
| `CI_ALLOW_RUNNERS` | Set to `true` to allow local runner changes, including automated scaling. Defaults to `false`. |
| `GITHUB_TOKEN` | Alternative to GitHub CLI authentication for API reads and actions. |
| `GITHUB_RUNNER_PAT` | Separate token for managing organization runners. |
| `ORG_NAME` | Organization where the local runners register. |
| `RUNNER_LABELS` | Defaults to `self-hosted,linux,x64,local`. |
| `RUNNER_IMAGE`, `RUNNER_GROUP`, `RUNNER_NAME_PREFIX` | Container image, GitHub runner group and runner name prefix. |
| `PORT` | Dashboard port. Defaults to `4319`. |
| `POLL_INTERVAL_MS` | Refresh interval in milliseconds. Defaults to `15000`. |
| `REPOS_JSON_PATH` | Path to a list of repositories to poll more frequently. |

<details>
<summary>Example repos.json</summary>

```json
{
  "projects": [
    { "name": "Console", "repository": "Northstar/Console", "role": "web" },
    { "name": "Gateway", "repository": "Northstar/Gateway" }
  ]
}
```

Set `REPOS_JSON_PATH=./repos.json` in `.env` and restart the server.

</details>

### Local display rules

Copy [ci.example.json](ci.example.json) to <code>ci.local.json</code> and restart. Groups and preview templates use lowercase owner/repository keys. Aliases use repository names. Runner pools match prefixes in order, so put the most specific first. Use HTTPS preview URLs with a <code>{number}</code> placeholder. Keep credentials out of these files. Display rules are visible in the dashboard.

### Troubleshooting

Run `npx ci-control --doctor` or `npm run doctor` from a source checkout to check local prerequisites, configuration and local write settings. This prints no tokens. After signing in with GitHub CLI, select **Check connection**. Restart the server after changing environment files.

An account with no accessible repositories starts with empty lists. To see example jobs, run `npx ci-control --demo` in a second terminal.

- **Missing organization or private repository** — Check `gh auth status`, repository access, the `read:org` scope and organization SSO authorization.
- **Unknown runner state** — Check permission to list organization runners. Job data alone cannot confirm idle capacity.
- **Stale data** — Check the connection indicator and hover over refresh to see the remaining GitHub API quota.
- **Missing error preview** — The log may be unavailable or the excerpt may contain no recognizable error.

## Development

After `npm ci`, start the API and frontend in separate terminals.

```bash
npm run dev
```

```bash
npm run dev:web
```

The API listens on port `4319` by default. [Vite](http://localhost:5178) proxies `/api` to it. If you change the backend port, update the [proxy configuration](vite.config.ts) too.

```bash
npm run typecheck
npm test
npm run build
npm run build:demo
npx playwright install chromium
npm run test:e2e
```

The UI lives in [src](src), GitHub and Docker integrations in [server](server), and shared types in [shared](shared). When reporting an issue, include reproduction steps, expected behavior and actual results. Use synthetic data for screenshots.

## Known limitations

- The connected dashboard is for a trusted local workstation. It has no login layer. Keep it on loopback.
- Polling can lag behind GitHub during rate limiting. Log previews can omit earlier failures.
- The demo uses a fixed set of jobs. It cannot run workflows or manage Docker.
- CI tests browser behavior in Chromium. Runner tests simulate GitHub and Docker.

## Project information

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [GNU AGPL v3 only](LICENSE)
