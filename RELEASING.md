# Releasing

This package is licensed under MPL-2.0. Keep the MPL-2.0 license text in `LICENSE`, the `license` field in `package.json` set to `"MPL-2.0"`, and the Exhibit A notice on MPL-covered source files.

## Automated checks

`CI` runs on `main`, version tags, pull requests, and manual dispatches. It tests Node.js 22.19 and 24, runs `npm run check`, and verifies the npm tarball with `npm pack --dry-run`.

`Publish npm` runs when a GitHub Release is published (or manually via `workflow_dispatch`). It checks the release tag against `package.json`, reruns the tests, and publishes through GitHub Actions OIDC Trusted Publishing. No `NPM_TOKEN` secret is used. An already published version is skipped so reruns are safe.

## First-time Trusted Publisher setup

npm requires a package to exist before a trusted publisher can be attached to it, so `0.1.0` is published once locally after interactive `npm login`:

```bash
npm publish --access public
npm trust github pi-openuncensored-provider \
  --repo Zhuocheng-Lang/pi-openuncensored-provider \
  --file publish.yml \
  --allow-publish
```

The workflow filename, repository, and package repository URL are case-sensitive. Versions published by this workflow after trust setup receive SLSA provenance attestations automatically. The workflow never reads local `~/.npmrc` credentials or long-lived publish tokens.

## Subsequent releases

1. Run `npm run check` and `npm pack --dry-run`.
2. Update `package.json`, `package-lock.json`, and `CHANGELOG.md`.
3. Commit and push `main` (`jj describe`, `jj bookmark set main -r @`, `jj git push --remote origin --bookmark main`).
4. Publish a GitHub Release tagged `vX.Y.Z` targeting `main`, with notes from `CHANGELOG.md`.

The release workflow publishes that version to npm after all checks pass.
