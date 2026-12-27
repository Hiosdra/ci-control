# CI Control roadmap

CI Control is a local dashboard for people following GitHub Actions across several repositories. These priorities describe what we want to learn next. They carry no release dates.

## Next

- **Explain missing access.** Distinguish an empty repository list from an API denial. When a feature is unavailable, show the operation that failed and a safe next step. Never display credentials or ask for unrelated permissions.
- **Make triage work from the keyboard.** Cover search, pinning, log navigation and focus restoration with browser tests. Check narrow layouts at 320 and 390 CSS pixels.
- **Make setup easier to diagnose.** Show where the CLI reads settings and how to recover from an occupied port. Keep diagnostics useful without printing configuration values.

## Later

- **Explain time estimates.** Show the sample count and whether a duration comes from a specific runner pool or the broader job history. Keep estimates hidden when there is too little history.
- **Explore disposable runner workspaces.** First measure setup time and cache costs on trusted sample jobs. Require explicit opt-in and verify cleanup after interrupted jobs before considering a rollout.

## Help choose the next improvement

[Open an issue](https://github.com/Hiosdra/ci-control/issues/new/choose) with a concrete task, the point where you had to leave the dashboard and what you expected to see. Use fictional names and remove logs containing secrets. Report security issues through the [private reporting process](SECURITY.md).

See [CONTRIBUTING.md](CONTRIBUTING.md) for local tests and the contributor agreement. Ideas and bug reports do not require a signature.
