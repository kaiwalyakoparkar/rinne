# Rinne: rules for agents

## After every change

- **Build and install the new app, without asking**, so the user can try it: `scripts/reload.sh` builds, signs,
  installs to `/Applications/Rinne.app` (the old copy goes to the Trash) and reopens it. Do it after each finished fix
  or feature, then say which commit is installed. A local install is not a release: it needs no OK.

## Versions and releases

- **Stay on 0.1.x.** Every update is the next patch: 0.1.1, 0.1.2, … Do not start 0.2 or 2.0 until the user says
  work on v2 begins.
- **One branch per release:** `release/0.1.N`, made from `main`. When that release is out, the next work goes on
  `release/0.1.N+1`.
- **First commit on a release branch sets its version** in `app/src-tauri/tauri.conf.json`, `app/package.json` and the
  `version =` line of `app/src-tauri/Cargo.toml`, `core/Cargo.toml` and `engine/Cargo.toml`; then refresh `Cargo.lock`
  and `app/package-lock.json`. Path-dependency `version = "0.1.0"` requirements stay as they are.
- **Into main by pull request**, merged with a merge commit (not squash or rebase). Merging and releasing each need the
  user's OK.
- **Release notes go in `docs/releases/v<version>.md`**, written on the release branch and kept up to date as work
  lands; `scripts/release.sh` publishes them and refuses to run without them.
- **Publish only with `scripts/release.sh`**, from a clean `main` after building and `scripts/sign.sh`. It uploads
  `Rinne-macos-arm64.zip` as `v<version>`, marks it **Latest** explicitly, and checks GitHub agrees. Every new release
  is Latest: `install.sh` downloads whatever Latest is.
