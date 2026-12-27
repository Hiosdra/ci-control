# Release checklist

CI Control is [public](https://github.com/Hiosdra/ci-control). Keep the separate private archive out of release branches and tags.

## Verify the candidate

- Update the version in both npm manifests and add a changelog entry. Run **Publish npm package** manually on master to build, test and dry-run the package without publishing it.
- Check the release commit on all three platforms and inspect the secret scan.
- With a fresh GitHub account, follow the README sign-in flow. Check the empty dashboard and confirm that the account sees only repositories it can access. Leave both write flags off.
- Check the draft release target against the tested commit.
- Verify private reporting, secret scanning and push protection in repository security settings.
- Run **Publish interactive demo** on master when the demo changes. Check [the deployment](https://hiosdra.github.io/ci-control/) in a signed-out browser.
- Verify anonymous installation from a fresh directory without a Git credential helper.

~~~sh
GIT_TERMINAL_PROMPT=0 git -c credential.helper= clone https://github.com/Hiosdra/ci-control.git
cd ci-control
npm ci
npm run doctor
npm run demo
~~~

Confirm the demo loads, pin a PR, open a log and check that write controls are disabled.

## Publish

- Publish a stable GitHub release tagged `vX.Y.Z` from the tested master commit. The tag must match the package version. The release triggers `.github/workflows/publish.yml`. Only the publish job receives OIDC access. Keep the npm trusted publisher set to `Hiosdra/ci-control` and `publish.yml`.
- After npm processing finishes, verify `npx ci-control@latest --version` and `npx ci-control@latest --demo` from a clean directory. If publication fails, check the registry before rerunning the failed job. Published versions are immutable.

## Contributor checks

The [signing form](https://cla-assistant.io/Hiosdra/ci-control) uses the [CI Control agreement](https://gist.github.com/Hiosdra/ec821a9de4a69f1e88730e4d06ca7b56). Keep signing records private.

1. For each new agreement version compare the signing text with the exact terms and privacy notice linked in [gate.json](../.github/cla/gate.json). Check the contact and export process in the [privacy notice](../CONTRIBUTOR_PRIVACY.md).
2. Confirm that CLA_ENABLED is true. Keep the pull_request_target policy scoped to cla-confirm.yml. Both workflows must run only trusted code from the workflow revision.
3. Use a temporary repository with a separate, non-binding test agreement for simulated signatures. Check that removing the confirmation blocks merging and that posting a fresh confirmation restores it. Verify the first external fork separately.
4. On master, Contributor agreements requires both CLA statuses and Required CI requires all five jobs from `ci.yml`. Update the ruleset if job names change. Administrators can bypass both rulesets for direct maintenance. Before merging a PR, verify all seven checks and do not use the bypass. Keep history protection separate and active without exemptions.
