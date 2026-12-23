# CI Control v0.1.0

Follow pull requests, running jobs and failures across GitHub repositories from one local dashboard. Pin a PR, jump to a failing step and compare job times across runner pools.

## Try it

With Node.js 24 installed, run the following commands in the extracted source directory.

~~~sh
npm ci
npm run demo
~~~

Open http://127.0.0.1:4320 to explore synthetic data. To connect GitHub, run `gh auth login` and `npm start`. Run `npm run doctor` to check local settings.

## Before enabling writes

GitHub mutations and local runner management are separate opt-ins. Use trusted private repositories for self-hosted runners. Read the [security policy](https://github.com/Hiosdra/ci-control/blob/v0.1.0/SECURITY.md) before enabling them.

The browser tests cover Chromium. The static demo uses sample jobs. GitHub polling and truncated logs can leave gaps in the live view.

Licensed under AGPL-3.0-only.
