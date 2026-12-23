# Publishing checklist

Keep the repository private until the owner chooses to publish. The demo workflow skips private repositories. No workflow changes visibility.

## Before launch

- Check the release commit on all three platforms and inspect the secret scan.
- With a fresh GitHub account, follow the README sign-in flow. Check the empty dashboard and confirm that the account sees only repositories it can access. Leave both write flags off.
- Check the draft release target against the tested commit.

## Once the repository is public

1. Enable private vulnerability reporting, secret scanning and push protection in repository security settings. Check the private reporting link from SECURITY.md.
2. Upload [the social preview](social-preview.png) under Settings, General.
3. Select GitHub Actions as the Pages source. Run **Publish interactive demo** on master. Check the deployment URL in a signed-out browser and add it to the README and repository website.
4. Verify anonymous installation from a fresh directory without a Git credential helper.

~~~sh
GIT_TERMINAL_PROMPT=0 git -c credential.helper= clone https://github.com/Hiosdra/ci-control.git
cd ci-control
npm ci
npm run doctor
npm run demo
~~~

5. Confirm the demo loads, pin a PR, open a log and check that write controls are disabled. Publish the reviewed release draft.
