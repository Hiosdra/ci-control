# CI Control

Follow pull requests, running jobs and failures across GitHub repositories in a local dashboard. Requires Node.js 24 or later.

Run `npx ci-control --demo` and open http://127.0.0.1:4320 to explore sample data without signing in.

For your own repositories, sign in with `gh auth login`, run `npx ci-control` and open http://127.0.0.1:4319. Press Ctrl+C to stop.

Run `npx ci-control --doctor` to check your setup. Optional configuration and history live in `~/.ci-control` (override with `CI_CONTROL_HOME`). GitHub writes and runner management are disabled by default.

[Source and configuration](https://github.com/Hiosdra/ci-control) · [Security](https://github.com/Hiosdra/ci-control/blob/master/SECURITY.md) · AGPL-3.0-only
