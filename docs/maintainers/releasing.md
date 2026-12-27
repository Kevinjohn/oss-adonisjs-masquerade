# Releasing

1. On a branch, bump `version` in `package.json` and turn `## Unreleased` into
   `## <version> - <YYYY-MM-DD>` (add a new empty `## Unreleased` above it).
2. Update the public `README.md` install command, asset filename and release-note link to that
   exact version. Review version-bearing contributor and integration instructions in the same
   branch. To move to another Account Kit release, run `pnpm bump:account-kit <version>`: it
   rewrites the URL, exact peer, lockfile entries, demo checksum and source commit together, and
   lists the lines left for you, such as the requirement ledger pin history. If that Account Kit
   release is not published yet, the first run sets only the version and URL; run the same command
   again after publication to set the checksum, integrity and commit. A Masquerade version bump does
   not select a new Account Kit release automatically.
3. Merge the PR.
4. Before dispatching `release`, run Code Conventions `release-readiness.yml` on `main`. Set
   `candidates` to `oss-adonisjs-masquerade`, or to the comma-separated repository slugs for the
   complete release set. Use optional `proposals` for unpublished consumers. Wait for success. No
   cross-repository secret is needed; the gate fetches and verifies the public
   build-provenance-attested evidence bundle automatically.
5. Run Actions → release → Run workflow on `main` and set the required numeric `readiness_run`
   input to the successful readiness run ID.

The release is a GitHub prerelease with the tarball attached; its notes carry the install command
and the SHA-256. `bash bin/release_check.sh` runs the package gate locally. The workflow reuses the
exact candidate archive from readiness, verifies the tag and release asset, and does not repack a
different candidate. It does not rewrite version-bearing documentation for you.

After every candidate in the release set is published, update the version index in
`oss-adonisjs-repos`, then run `pnpm verify:published <evidence-directory>` from Code Conventions.
See the [release candidate verification
procedure](https://github.com/Kevinjohn/oss-adonisjs-code-conventions#verify-a-release-candidate).
