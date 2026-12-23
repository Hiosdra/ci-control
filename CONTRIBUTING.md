# Contributing to CI Control

Use Node.js 24 and npm. Fork the repository, create a branch, run `npm ci` and start `npm run demo`. The demo uses fictional repositories and does not require credentials.

Before opening a pull request, run the following checks.

```bash
npm run typecheck
npm test
npm run build
npm run build:demo
npx playwright install chromium
npm run test:e2e
```

Include the user-facing change, reproduction steps and test results. Keep English UI strings consistent and check narrow screens and keyboard navigation. To regenerate documentation images, set `UPDATE_DOCS=1` for the E2E command. Never use live project data in public examples.

Keep runner tests isolated from Docker and GitHub. Do not enable writes or use personal tokens in CI. Read [SECURITY.md](SECURITY.md) before reporting security issues.

Contributions are distributed under the project's [GNU AGPL v3](LICENSE).
