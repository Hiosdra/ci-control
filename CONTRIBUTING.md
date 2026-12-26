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

## Contributor license agreement

**External merges are paused while we verify the signing process.** Please wait for activation before submitting a signature or posting a confirmation. You can already report bugs and suggest features through GitHub Issues.

CI Control is distributed under [AGPL-3.0-only](LICENSE). You keep the copyright to your work. The [CI Control CLA 1.0.0](https://github.com/Hiosdra/ci-control/blob/8dac8f3acc5b6fdb944f32f1ca8cedd410a00081/CLA.md) also lets the project owner release CI Control under other terms, including paid closed-source ones. Read it and the [contributor privacy notice](https://github.com/Hiosdra/ci-control/blob/32c2dacc8a40a76da2460873a3b316e586a15622/CONTRIBUTOR_PRIVACY.md) before you contribute.

1. Open a pull request and sign through the CLA Assistant link posted there. You sign once per version of the agreement.
2. Post `/cla 1.0.0` as a separate comment on every pull request. Later commits to the same pull request need no new comment.
3. Every other author of commits in the pull request does the same.

Both `license/cla` and `CLA / PR confirmation 1.0.0` must pass before a merge. Disclose third-party and generated material in the pull request description. If an employer or client owns rights in your work, write to oskardrozdadev@gmail.com before submitting it. Never post personal details or employer documents in a pull request.

By submitting a pull request without signing, you do not grant the additional rights in the CLA, and the change cannot be merged.
