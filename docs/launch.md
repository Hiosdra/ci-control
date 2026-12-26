# Release checklist

CI Control is [public](https://github.com/Hiosdra/ci-control). Keep the separate private archive out of release branches and tags.

## Verify the candidate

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

Confirm the demo loads, pin a PR, open a log and check that write controls are disabled. Publish the reviewed release draft.

## Contributor checks

Keep external merges paused until the following checks have been verified. The [signing form](https://cla-assistant.io/Hiosdra/ci-control) uses the [CI Control agreement](https://gist.github.com/Hiosdra/ec821a9de4a69f1e88730e4d06ca7b56). Keep signing records private.

1. For each new agreement version compare the signing text with the exact terms and privacy notice linked in [gate.json](../.github/cla/gate.json). Check the contact and export process in the [privacy notice](../CONTRIBUTOR_PRIVACY.md).
2. Confirm that CLA_ENABLED is true. Use a test PR from a consenting external contributor to verify that both checks block an unsigned change. Verify the separate signature and unedited confirmation comment. Check that removing the comment revokes the confirmation and a new author needs a separate confirmation.
3. Compare the actual status names and providers with the disabled ruleset. Verify handling of owner and Dependabot changes. Required checks can also block direct pushes. Confirm the intended owner workflow before enabling enforcement. Keep the existing history protection active.
4. Only after both checks work, activate the contributor ruleset, announce activation in CONTRIBUTING.md and retest on a fresh pull request. Keep third-party signing records private.
