# Personal TestFlight releases

The iOS release branch is `release/personal-testflight` in `/Users/tim/Projects/t3code-personal-testflight`. Fetch official T3 Code updates from `origin/main` and publish the release branch to the `fork` remote. The Mac builds and signs T3 Code Cookies for the existing Personal Testing group.

## Sync upstream

1. Fetch `origin main` and merge the fetched tip into the release branch. Verify the checked-out branch and inspect local edits before merging. Allow each merge to finish or report its blocker before starting another.
2. Preserve newly added upstream behavior and working fork features. Review the upstream diff and each conflicting hunk. When upstream demonstrably covers an entire fork feature, remove the duplicate and verify the relevant entry points and behavior. The fork currently carries browser-cookie sign-in and reconnect, authenticated browser and device streams, PR reply and review dictation, and the personal iOS build configuration.
3. Regenerate mobile translation catalogs from the merged source and preserve any fork translations. Regenerate the lockfile with pnpm if its inputs change and verify a frozen install. Run the affected mobile and shared runtime tests, and the repo's scoped lint, format, and type checks. Resolve each failure before release.
4. Verify that the React Native mobile build excludes the crash reporting SDK and source map upload, omits the connection trace exporter and settings, and suppresses connection analytics parameters. Verify the personal bundle ID and TestFlight profile, including disabled Expo OTA updates. Environment connections and optional T3 Connect sign-in remain functional.
5. Commit the merge and publish only `release/personal-testflight` to `fork`. Run the release command below. Each sync of a new upstream tip gets a TestFlight build. Commits that arrive between checks ship together.

## Build and distribute

From the release worktree, run:

```sh
vp exec node "$HOME/.codex/t3code-testflight/release-personal.ts" --if-needed
```

The Mac-local script uses the existing Apple signing configuration. It picks the next build number, uploads the signed archive, waits for Apple to process it, and verifies it in Personal Testing. It resumes a recorded upload for the same commit after an interruption. For a known uploaded build, `--finalize BUILD` resumes TestFlight group assignment.

When a sync produces a release, report the version, build number, upstream and release commits, and any fork feature replaced by upstream. When a check fails, report the error and leave the last validated TestFlight build available.
