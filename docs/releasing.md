# Releasing

VIZ ships as the npm package [`vizlang`](https://www.npmjs.com/package/vizlang) (the `viz` command) and as the
Docker Hub image `vizlang/viz`. Both come from one manual workflow, [`release.yml`](../.github/workflows/release.yml),
run from the same commit. Nothing is published on push.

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

   npm stores no token for this: the workflow proves who it is with GitHub's OIDC token, and npm adds provenance on
   its own. npm does not check these fields when you save them, so a typo shows up only when a publish fails. A new
   entry must be used by a successful publish within two days, so add it right before a release.
3. If npmjs.com has no settings page for a name that was never published, publish the first version from a
   maintainer's machine (`npm ci`, `npm run build`, `npm login`, `npm publish --workspace vizlang --access public`
   from a clean checkout of the release commit), then add the trusted publisher for the versions after it.
4. Then, in the package's settings, require two-factor authentication and disallow tokens for publishing.

### Docker Hub

1. The Docker Hub namespace `vizlang`. A free Docker account named `vizlang` works; an organization needs a paid
   plan or the Docker-Sponsored Open Source program.
2. A public repository `vizlang/viz`.
3. A personal access token of that account with Read & Write access.
4. In the `dockerhub` environment: the variable `DOCKERHUB_USERNAME` (`vizlang`) and the secret `DOCKERHUB_TOKEN`
   (the token). The secret can be set without it ever appearing in a terminal's history:

   ```sh
   gh secret set DOCKERHUB_TOKEN --env dockerhub -R VIZlang/viz
   ```

   To push somewhere else, set the repository variable `DOCKERHUB_IMAGE` (for example `another/viz`).

## Each release

1. Set the version in `packages/vizlang/package.json` and add it to `CHANGELOG.md`, in a reviewed pull request.
2. Actions > Release > Run workflow, on the release branch, with the version and both boxes unticked. This dry run
   installs from the lockfile, builds, runs the tests and examples, packs, builds the image and checks that it
   answers the version and proves the README's payment service.
3. Run it again with **Publish the package to npm** and **Push the image to Docker Hub** ticked, and approve the two
   deployments. The image gets the tags `X.Y.Z`, `X.Y` and, unless the version has a pre-release part, `latest`,
   for `linux/amd64` and `linux/arm64`.
4. Check what was published:

   ```sh
   npm view vizlang version
   docker run --rm vizlang/viz --version
   ```

5. Tag the commit `vX.Y.Z` and publish a GitHub release with the changelog entry.

An npm version can never be published twice. If the npm job succeeds and the Docker job fails, fix the cause and
run the workflow again with only the Docker box ticked.

## Using the image

```sh
docker run --rm -v "$PWD:/work" vizlang/viz check service.viz component.viz
```

The container runs as the unprivileged `node` user in `/work`. On Linux, add `--user "$(id -u):$(id -g)"` to
commands that write files, such as `viz gen --out`.
