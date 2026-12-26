# Publishing checklist

Keep the repository private until the owner chooses to publish. The demo workflow skips private repositories. No workflow changes visibility.

## Before launch

- Check the release commit on all three platforms and inspect the secret scan.
- With a fresh GitHub account, follow the README sign-in flow. Check the empty dashboard and confirm that the account sees only repositories it can access. Leave both write flags off.
- Check the draft release target against the tested commit.

## Once the repository is public

1. Keep external merges paused until the contributor checks below have been verified.
2. Enable private vulnerability reporting, secret scanning and push protection in repository security settings. Check the private reporting link from SECURITY.md.
3. Upload [the social preview](social-preview.png) under Settings, General.
4. Select GitHub Actions as the Pages source. Run **Publish interactive demo** on master. Check the deployment URL in a signed-out browser and add it to the README and repository website.
5. Verify anonymous installation from a fresh directory without a Git credential helper.

~~~sh
GIT_TERMINAL_PROMPT=0 git -c credential.helper= clone https://github.com/Hiosdra/ci-control.git
cd ci-control
npm ci
npm run doctor
npm run demo
~~~

6. Confirm the demo loads, pin a PR, open a log and check that write controls are disabled. Publish the reviewed release draft.

## Contributor checks

During private development leave CLA_ENABLED unset or false and the **Contributor agreements** ruleset disabled. The workflow also requires a public repository. Never send private PRs or signing records to a test fixture.

1. After publication, connect CLA Assistant to this repository. Compare the signing text with the exact terms and privacy notice linked in [gate.json](../.github/cla/gate.json). Check the contact and export process in the [privacy notice](../CONTRIBUTOR_PRIVACY.md).
2. Set the repository variable CLA_ENABLED to true. Use a test PR from a consenting external contributor to verify that both checks block an unsigned change. Verify the separate signature and unedited confirmation comment. Check that removing the comment revokes the confirmation and a new author needs a separate confirmation.
3. Compare the actual status names and providers with the disabled ruleset. Verify handling of owner and Dependabot changes. Required checks can also block direct pushes. Confirm the intended owner workflow before enabling enforcement. Keep the existing history protection active.
4. Only after both checks work, activate the contributor ruleset, announce activation in CONTRIBUTING.md and retest on a fresh pull request. Keep third-party signing records private.
