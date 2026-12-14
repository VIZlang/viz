# Releasing

VIZ ships as the npm package [`vizlang`](https://www.npmjs.com/package/vizlang) (the `viz` command) and as the
Docker Hub image `vizlang/viz`. Both come from one manual workflow, [`release.yml`](../.github/workflows/release.yml),
and from the same commit: the image is built from the commit npm recorded for the version. Nothing is published on
push.

## One-time setup

### GitHub environments

In this repository, Settings > Environments, create `npm` and `dockerhub`. Give each a required reviewer (a
maintainer) and limit its deployment branches to the release branch. A release run then waits for that approval
before it publishes anything.

### npm

1. The maintainer's npm account has two-factor authentication on.
2. On npmjs.com, package `vizlang` > Settings > Trusted publishing, add a GitHub Actions publisher:

   | Field | Value |
   | --- | --- |
   | Organization or user | `VIZlang` |
   | Repository | `viz` |
   | Workflow filename | `release.yml` |
   | Environment name | `npm` |
   | Allowed actions | leave direct `npm publish` off; `npm stage publish` is always allowed |

   npm stores no token for this: the workflow proves who it is with GitHub's OIDC token, and npm adds provenance on
   its own. The workflow only stages the package (`npm stage publish`, npm 11.15.0 or later). A staged version is
   not public until a maintainer approves it on npmjs.com with two-factor authentication, so a compromised workflow
   cannot release on its own. npm does not check these fields when you save them, so a typo shows up only when a
   run fails. A new entry must be used within two days, so add it right before a release.
3. If npmjs.com has no settings page for a name that was never published, publish the first version from a
   maintainer's machine (`npm ci`, `npm run build`, `npm login`, `npm publish --workspace vizlang --access public`
   from a clean clone of the release commit, so that npm records its `gitHead`; not from a `git worktree`, where npm
   records none), then add the trusted publisher for the versions after it. If npm recorded no `gitHead`, give the
   Docker run the commit in the **commit** field: the job builds the package at that commit and pushes the image only
   if every file equals the one on npm.
4. Then, in the package's settings, require two-factor authentication and disallow tokens for publishing.

### Docker Hub

1. The Docker Hub namespace `vizlang`. A free Docker account named `vizlang` works; an organization needs a paid
   plan or the Docker-Sponsored Open Source program.
2. A public repository `vizlang/viz`.
3. A personal access token of that account with Read & Write access.
4. In the `dockerhub` environment: the variable `DOCKERHUB_USERNAME` and the secret `DOCKERHUB_TOKEN` (the
   token). `DOCKERHUB_USERNAME` is the Docker ID of the account that owns the token: `vizlang` while `vizlang` is
   a personal account. If the namespace becomes an organization, use a member's Docker ID with that member's
   token, or the organization's name with an organization access token. The secret can be set without it ever
   appearing in a terminal's history:

   ```sh
   gh secret set DOCKERHUB_TOKEN --env dockerhub -R VIZlang/viz
   ```

   To push somewhere else, set the repository variable `DOCKERHUB_IMAGE` (for example `another/viz`).

## Each release

1. Set the version in `packages/vizlang/package.json` and in `packages/vizlang/src/version.ts` (the same; the CLI test
   fails when they differ), and add it to `CHANGELOG.md`, then run `npx tsx scripts/codes.ts`
   so that `packages/vizlang/codes.json` carries the new version (`test/codes.ts` fails otherwise), and commit the three
   files in a reviewed pull request.
2. Actions > Release > Run workflow, on the release branch, with the version and both boxes unticked. This dry run
   installs from the lockfile, builds, runs the tests and examples, packs, builds the image and runs
   `scripts/smoke-image.sh` on it: the image must answer the version and prove the README's payment service.
3. Run it again with **Stage the package on npm** ticked, and approve the `npm` deployment.
4. On npmjs.com, Staged Packages, review `vizlang@X.Y.Z` and approve it with two-factor authentication (or
   `npm stage approve <stage-id>`). Now it is public under its dist-tag: `latest` for the newest stable version,
   `next` for a pre-release (a `-` before any `+` build metadata), and `release-X.Y` for a maintenance release (a
   stable version below the current `latest`, such as `0.1.3` after `0.2.0`), so that `latest` never moves back.
5. Run the workflow again with only **Push the image to Docker Hub** ticked, and approve the `dockerhub`
   deployment. The job looks up the commit npm recorded for `vizlang@X.Y.Z` (`gitHead`), builds the image from that
   commit for `linux/amd64` and `linux/arm64`, pushes the tag `X.Y.Z`, `X.Y` unless the version is a pre-release, and
   `latest` only when npm's `latest` is this version, then smoke-tests the pushed image on both platforms. If the push or the test fails,
   fix the cause and run this step again: it always builds from the npm release's commit.
6. Check what was published, with the full version (`latest` stays on the last stable version during a
   pre-release):

   ```sh
   npm view vizlang@X.Y.Z version
   docker run --rm vizlang/viz:X.Y.Z --version
   ```

7. Tag the commit `vX.Y.Z` and publish a GitHub release with the changelog entry.

An npm version can never be published twice. If it was staged from the wrong commit, reject it on npmjs.com before
approving, and stage again.

## Using the image

```sh
docker run --rm -v "$PWD:/work" vizlang/viz check service.viz component.viz
```

The container runs as the unprivileged `node` user in `/work`. On Linux, add `--user "$(id -u):$(id -g)"` to
commands that write files, such as `viz gen --out`.
