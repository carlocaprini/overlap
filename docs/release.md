# Release management

## Candidate checks

The **Candidate / candidate** job runs on the public repository's standard Ubuntu runner when a pull request is Ready, and again on subsequent changes to a Ready PR. It explicitly checks out and verifies the PR head, installs the lockfile, builds the browser and Worker assets, and runs the local acceptance suite. Drafts can run the same suite locally. Require the exact green head, clean scope and current base before merge. Independent review is required, except for editorial-only changes to documentation or release-note text that do not alter product behavior, code, configuration, dependencies, workflows or generated version artifacts; the author may review those changes. The owner may request an additional review of the version PR. Configure branch protection and required reviews in the repository settings. Workflow files alone do not enable protection.

A functional merge never deploys. **Prepare version / prepare** runs on the merged main commit. Changesets produces the package/lockfile version and changelog in a separate draft PR on `changeset-release/main`. With no changesets the job reports a no-op. Enable the repository setting permitting Actions to create pull requests for version preparation. If the branch or PR differs from its owned generated state, reconcile before another run. Review the version diff and exact candidate again after regeneration.

## Public release notes

Changesets are the source of release notes. Write each entry in English as a concise, standalone description of a meaningful change for hosts or self-host operators. Lead with the outcome rather than implementation mechanics. Explain new capabilities, usability improvements, fixes and relevant compatibility, migration or upgrade requirements; choose the appropriate version bump using the existing Changesets workflow. Describe only behavior included in the change or release, qualify limitations and avoid promises about unimplemented features. A documentation-only editorial policy change does not require a product release.

The entire repository is public from the moment content is written. Review changesets, issue/PR titles and bodies, comments, generated changelog and release notes, screenshots, examples and evidence before committing or publishing. Use synthetic examples and only product information appropriate for a public audience. Exclude private or customer/guest data, credentials, private URLs, local paths, private deployment details, nonpublic evidence, personal workflows and internal commercial or strategic context. Public installation instructions may include the generic technical details necessary for self-hosting. Summarize sensitive fixes at a safe level without publishing confidential details. Never rely on later redaction or the automated public-content scan alone.

Review the generated changelog and the exact version diff for accuracy, scope, duplication, language and public suitability as part of the existing version review. Keep CHANGELOG.md as the complete history. New release records contain only the section for their exact version. The build prepares a bounded excerpt from that section for the authenticated Overview; it is displayed only when it matches the installed release version. Do not manually maintain a second editorial history or rewrite previous releases as part of routine version preparation. Candidate CI and the owner merge still apply. Mark user-facing text with `<!-- novita -->` and `<!-- /novita -->`; unmarked technical details stay in the changelog and GitHub Release.

## Optional live validation

A single public Worker is supported. The owner may request additional live validation when appropriate; it is not a prerequisite for an explicitly authorized release. Exercise CI and recovery scenarios locally with isolated synthetic state. For live checks, use authorized test accounts and a dedicated test calendar. Schedule disruptive provider checks with the owner. Keep tokens, event content, identities, share URLs and guest contact data out of records.

- Complete the guided and manual installation on Workers Free. Verify the SQLite object, migrations, alarm restart, static routing, HTTPS, cookies, origin protection, platform log settings and Turnstile verification.
- Connect one Google account through the intended consent configuration. Test read and destination grants, selected shared calendar ACLs, reconnect, revocation and durable refresh beyond the applicable testing-mode expiry.
- Add an optional iCloud account. Check actual authenticated discovery, selected shared calendar REPORTs, partial permissions, recurrence, timezones and revocation.
- Create, move and cancel an authorized synthetic appointment. Inspect the attendee and organizer copies, invitation delivery, ETag behavior, Meet generation/repair and recovery from uncertain writes. Verify management fragment delivery, scanner GETs and exposure to forwarding/shared calendars.
- Use the intended remote MCP client to initialize, discover and call tools with independent scoped tokens. Verify expiry, revocation and refusal of unrelated reads/writes. Do not promise support for clients that require a different authorization mechanism.
- Measure deployed CPU, duration, rows, storage, bursts, alarms, provider calls, image generation, KDF and backup limits. Assess shared account quotas. Complete human keyboard, assistive-technology and mobile usability checks in both languages.
- Restore an encrypted backup in isolation and reconcile against a known, complete ledger. Validate the real previous deployment and rollback target when they exist. Record absence of a predecessor explicitly for the first release.

## Authorized publication

Merge of the reviewed version PR is the ordinary authorization to publish. The
**Publish reviewed version** workflow runs on a main-branch push, selects the exact
owner-merged version PR, builds and tests its candidate, deploys it, verifies the
active Worker and creates the tag and GitHub Release. Functional PRs and tag pushes do not publish. The production environment
uses the existing Cloudflare credentials. During transition remove the extra
required reviewer from that environment so the PR merge is the only ordinary
approval. Do not remove domain, readiness, or deployment checks. For a failed publication, the owner can run the workflow manually on main to recover
the latest owner-merged version. Recovery checks main ancestry and permits only
specified release-control changes after the candidate; other changes prevent it.

Configure the `production` environment to allow the trusted `main` branch. Set
`PUBLIC_ORIGIN` and `WORKER_NAME` as environment variables and
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `READINESS_TOKEN` as
environment secrets. For a custom domain, set `CUSTOM_DOMAIN_ZONE` to its existing
zone. Scope the deploy token to the intended Worker and zone with Worker editing
and Workers Routes write access; the first custom-domain installation also needs
zone and DNS read access to verify the hostname is unused. The publisher checks
domain ownership and rejects extra Worker routes on upgrades.

For a first installation, also set the environment secret `FIRST_INSTALL_BINDINGS`
to a JSON object with the seven string bindings `OWNER_VERIFIER`, `CREDENTIAL_KEY`,
`CAPABILITY_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SITE_KEY`
and `TURNSTILE_SECRET` from the installation guide. The publisher validates these
and supplies them with `READINESS_TOKEN` only on the first upload; upgrades retain
the existing Worker bindings. [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

If a version PR is missing or stale, open **Actions → Prepare version → Run
workflow** on `main`; this only prepares the PR. Mark the resulting PR Ready,
approve workflow runs if GitHub asks, check the notes and CI, then merge. For
publication errors inspect the run. A retry can complete a verified upload without
uploading again; ambiguous deployment state stops for investigation.

The publisher automatically maintains one bot-owned evidence issue per version PR
and candidate. It reads legacy bot receipts on the version PR as well as the
evidence issue, and stops if evidence is ambiguous or an earlier upload is
uncertain. No manual evidence issue, SHA, PR number or Worker UUID is needed.
Existing domain and binding setup remains as described in the installation guide.

The installed version is supplied by the release deployment as `RELEASE_VERSION` and exposed through the local version endpoint. Self-hosters deploying a verified tag may configure that value to the exact tag version. Leave it unset for untagged builds. Public pages and the authenticated Control Center link to the matching release when the installation reports a valid version; otherwise they retain the generic releases link.
