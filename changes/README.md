# Unreleased changes

Every change that users should read about gets one small file here, so two pull requests never edit the same lines of `CHANGELOG.md`.

These notes are for customers: `CHANGELOG.md` is published as the release notes on the website and on GitHub. A change to our own tooling, CI, tests or release process gets no file here; say it in the pull request instead.

Name it `<slug>.<kind>.md`, for example `savings-tab.added.md`. The kind is `added`, `changed`, `deprecated`, `removed`, `fixed` or `security`. The file holds the entry as it should read in the changelog, in plain English, without a leading `- `. Continuation lines are fine.

Do not edit `CHANGELOG.md` in a pull request: CI refuses it. The one exception is a correction that only removes entries from an already released section, or retitles it. The release step turns these files into the release section and removes them:

```sh
node scripts/changelog-fragments.cjs release 1.4.0 "Title of the release"
```
