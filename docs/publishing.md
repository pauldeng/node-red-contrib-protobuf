# Publishing

This guide is for the owner of the package. A published GitHub Release starts `.github/workflows/publish.yml`. The workflow publishes to npm with provenance, through [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/). The repository stores no npm token.

An npm version cannot be replaced after it is published. Find problems before you publish the Release.

## How the workflow works

1. **Pack job.** It checks out the commit of the Release. It stops if one of these is true:
   - the Release is a prerelease, or the tag has a `-`;
   - the tag is not `v` plus the version in `package.json`;
   - the commit is not on the first-parent history of `master`.

   Then it runs `npm ci`, `npm run test:ci`, and `npm run test:pack`, packs one `.tgz` file, and uploads it.
2. **Publish job.** It waits for the approval of the environment `release`. Then it downloads that file and runs `npm publish ./*.tgz --provenance --access public`. It has no checkout and no project code, because this job holds the OIDC identity.

## Owner steps for a release

Do these steps in this order. A wrong order makes the publish fail, or removes the approval.

1. **Create the environment.** In the GitHub repository settings, create the environment `release` with a required reviewer. Do this first. If a workflow names an environment that does not exist, GitHub creates it with no protection.
2. **Merge.** Merge the release commit to `master`. It has the new version in `package.json` and `package-lock.json`, and the entry for that version in `CHANGELOG.md` without the word "unreleased". Check that `master` has this commit.
3. **Check.** On the release commit, run:

   ```bash
   npm ci
   npm outdated
   npm audit --omit=dev
   npm run test:full
   npm run test:pack
   ```

   Look at `npm outdated`, and at protobuf.js releases after the version in `package.json`. Read the open protobuf.js issues that the README names.
4. **Set the trusted publisher.** On npmjs.com, open the package settings. Replace the trusted publisher with: repository `pauldeng/node-red-contrib-protobuf`, workflow file `publish.yml`, environment `release`, and **Allow npm publish** on. Do this only when the release is ready. A new publisher expires after two days without a publish, and by default it permits only staged publishing.
5. **Publish the Release.** In GitHub, create the Release with the tag `vX.Y.Z` on the newest commit of `master`. Do not mark it as a prerelease. Paste the entry of `CHANGELOG.md` as the text.
6. **Approve.** Approve the `release` environment when the pack job has passed.
7. **Confirm.** Check that the version is on <https://www.npmjs.com/package/@pauldeng/node-red-contrib-protobuf> with the provenance badge. Then refresh the entry on the [Node-RED Flow Library](https://flows.nodered.org/add/node).

Also do these steps once:

- Turn on private vulnerability reporting in the repository settings. [SECURITY.md](../.github/SECURITY.md) names it.
- Protect `master`: allow changes only by pull request, and require the CI checks.

## A bad release

A tag and a version cannot be reused. Fix the problem, raise the version, and publish a new Release.

If a version is harmful, deprecate it:

```bash
npm deprecate '@pauldeng/node-red-contrib-protobuf@X.Y.Z' 'Reason; use X.Y.Z+1'
```

`npm deprecate` does not remove the version. It shows a warning on install.

## Other automation

- `.github/workflows/ci.yml` runs on each push to `master` or `main`, and on each pull request.
- `.github/dependabot.yml` opens update pull requests for npm packages and GitHub Actions. Actions are pinned to a commit hash.
