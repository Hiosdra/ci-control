# Security policy

## Reporting a vulnerability

Use [private vulnerability reporting](https://github.com/Hiosdra/ci-control/security/advisories/new) if available. Otherwise contact the maintainer privately through the contact information on their GitHub profile. Do not post a public issue with sensitive details. Include the commit, operating system, affected feature and a minimal reproduction using synthetic data.

## Trust boundaries

- Run CI Control on a trusted workstation. Keep the server on loopback. It has no user login. Local processes can access repository metadata, job logs and enabled controls. Do not expose it through a public proxy, tunnel or shared development environment.
- New installations block GitHub mutations and runner management independently. Read-only mode still reads GitHub data, writes local metrics and checks local Docker status. To explore without connecting anything, run `npm run demo`.
- Use a dedicated fine-grained token limited to selected repositories when possible. Start with read access to metadata, pull requests and Actions. Grant organization runner read access only if you need the runner inventory. Reruns, cancellation and approvals require Actions write access. Marking drafts ready requires pull request write access.
- The GitHub CLI fallback inherits the active account's permissions. Where possible, supply a separate `GITHUB_RUNNER_PAT` with organization self-hosted runner write permission instead of extending the dashboard token. The registration token passed to the container is temporary. Keep the host, Docker daemon and container logs private.
- Never commit local credentials, logs, metrics or organization configuration. Review job output before copying it into issues or other services.

## Self-hosted runners

Only run trusted workflows in private repositories. Restrict a dedicated runner group in GitHub to those repositories. Verify those restrictions before enabling Auto. Labels route jobs and do not enforce repository access. Review the exact revision and workflow changes before approving a run, especially for external contributions.

The Compose configuration reuses workspaces and caches. A job can leave files for later jobs. Use isolated disposable machines for untrusted jobs. Do not mount the host Docker socket. The image disables runner auto-update, so review and refresh it regularly. Prefer a reviewed image digest in `RUNNER_IMAGE`. See [GitHub's secure use reference](https://docs.github.com/en/actions/reference/security/secure-use).

To disable writes, set both opt-ins to false and restart. This also pauses automatic scaling. It does not stop existing runners. Drain them first and revoke any exposed credentials.
