# Release management

## Candidate checks

The **Candidate / candidate** job runs on the public repository's standard Ubuntu runner when a pull request is Ready, and again on subsequent changes to a Ready PR. It explicitly checks out and verifies the PR head, installs the lockfile, builds the browser and Worker assets, and runs the local acceptance suite. Drafts can run the same suite locally. Require the exact green head, independent review, clean scope and current base before merge. Configure branch protection and required reviews in the repository settings. Workflow files alone do not enable protection.

A functional merge never deploys. **Prepare version / prepare** runs on the merged main commit. Changesets produces the package/lockfile version and changelog in a separate draft PR on `changeset-release/main`. With no changesets the job reports a no-op. Enable the repository setting permitting Actions to create pull requests for version preparation. If the branch or PR differs from its owned generated state, reconcile before another run. Review the version diff and exact candidate again after regeneration.

## Live validation gates

Use a distinct staging installation and authorized synthetic accounts. Record dates, version IDs, observed results and sanitized failure codes. Keep tokens, event content, identities, share URLs and guest contact data out of evidence.

- Complete the guided and manual installation on Workers Free. Verify the SQLite object, migrations, alarm restart, static routing, HTTPS, cookies, origin protection, platform log settings and Turnstile verification.
- Connect one Google account through the intended consent configuration. Test read and destination grants, selected shared calendar ACLs, reconnect, revocation and durable refresh beyond the applicable testing-mode expiry.
- Add an optional iCloud account. Check actual authenticated discovery, selected shared calendar REPORTs, partial permissions, recurrence, timezones and revocation.
- Create, move and cancel an authorized synthetic appointment. Inspect the attendee and organizer copies, invitation delivery, ETag behavior, Meet generation/repair and recovery from uncertain writes. Verify management fragment delivery, scanner GETs and exposure to forwarding/shared calendars.
- Use the intended remote MCP client to initialize, discover and call tools with independent scoped tokens. Verify expiry, revocation and refusal of unrelated reads/writes. Do not promise support for clients that require a different authorization mechanism.
- Measure deployed CPU, duration, rows, storage, bursts, alarms, provider calls, image generation, KDF and backup limits. Assess shared account quotas. Complete human keyboard, assistive-technology and mobile usability checks in both languages.
- Restore an encrypted backup in isolation and reconcile against a known, complete ledger. Validate the real previous deployment and rollback target when they exist. Record absence of a predecessor explicitly for the first release.

## Authorized publication

The owner separately reviews and merges the version PR. Configure a protected **production** environment with required reviewers, trusted default branch and narrowly scoped Cloudflare account credentials. Set environment variables `PUBLIC_ORIGIN` and `WORKER_NAME` and environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. If these controls or hosted permissions are unavailable, leave publication disabled.

Create owner-authored release evidence only when the live gates have passed. Close that repository issue with the separate exact line `Verified release candidate <40-character merged commit>`. The protected **Publish reviewed version** dispatch takes the merged SHA, version PR number, actual previous Worker version UUID (or `first`) and evidence issue number. The workflow checks the invoking and rerunning actors, default branch tip, same-repository merged version branch, title, merge actor and exact evidence. This dispatch is a separate publication authorization. A functional PR, tag push, PR from a fork or routine main push cannot trigger publishing.

Publication serializes the operation, runs the full suite against the candidate and deploys the built Worker with its tested assets. It compares the single 100% active version in the Cloudflare deployment API with the version metadata returned by the installation and verifies public HTML, the private API boundary and authenticated installation readiness (required binding formats and active ledger schema). Only then can it create the immutable version tag and GitHub Release. The publisher reads the exact uploaded UUID from Wrangler’s deployment output and stores a hash on the authorized evidence issue using the Actions bot. The hash binds the target, commit, built Worker, static files and uploaded UUID. A retry can reuse that specific active version after checking its proof. If upload succeeded before its proof was stored, inspect the active deployment and explicitly select its UUID as the predecessor for a fresh tested upload. Investigate an ambiguous deploy, failed smoke or conflicting tag against actual deployment state. If main advances after the verified upload is recorded, rerun the owner-authorized workflow for that same reachable version. It verifies ancestry, the active upload, its artifact hash and smoke before creating a missing tag and completing the GitHub Release. An existing tag must identify that same commit. A fresh upload still requires the current main tip. Do not move tags. Self-hosters upgrade explicitly from their chosen release.

The candidate targets an initial version PR. No production, live account, release or downstream upgrade outcome is implied by candidate CI.
