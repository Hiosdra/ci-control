# CI Control v0.1.1

This maintenance release opens external contributions and updates the build tools. Existing installations can keep their settings. After updating the source, run `npm ci` with Node.js 24 and restart CI Control.

## Try it

Explore the [live demo](https://hiosdra.github.io/ci-control/) without signing in, or run these commands in the extracted source directory with Node.js 24 installed.

~~~sh
npm ci
npm run demo
~~~

Open http://127.0.0.1:4320 to explore synthetic data. To connect GitHub, run `gh auth login` and `npm start`. Run `npm run doctor` to check local settings.

## Highlights

- Separate workflows check pull requests and contributor confirmations. See the [contribution guide](https://github.com/Hiosdra/ci-control/blob/v0.1.1/CONTRIBUTING.md) for signing instructions.
- The dashboard and demo now build with Vite 8. Type checking uses TypeScript 7 and Node.js 24 declarations.
- Updated GitHub Actions and grouped related dependency updates to reduce pull request volume.

## Before enabling writes

GitHub mutations and local runner management are separate opt-ins. Use trusted private repositories for self-hosted runners. Read the [security policy](https://github.com/Hiosdra/ci-control/blob/v0.1.1/SECURITY.md) before enabling them.

The browser tests cover Chromium. The static demo uses sample jobs. GitHub polling and truncated logs can leave gaps in the live view.

Licensed under AGPL-3.0-only.
