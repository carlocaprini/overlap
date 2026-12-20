# Contributing to Overlap

Use the Node version in `.node-version`, commit the npm lockfile and keep the Worker and browser client in one package. Run `npm ci`, install the pinned Playwright Chromium headless shell and run `npm run check`. Start an isolated local instance with `npm run dev`.

- When a product change affects the README or its synthetic screenshots, update them in the same PR where practical; otherwise link a focused follow-up and explain the gap. If no README change is needed, record why.
- Keep timezone math and scheduling policy in `src/domain`. Use integer UTC milliseconds, elapsed meeting minutes and half-open intervals. Calendar availability and local reservations must both allow the entire protected interval.
- Route all booking links to the same host object. Commit reservation and capacity changes together. Persist intent before network writes. Verify event identity, fields and operation phase after asynchronous calls. A timeout must leave uncertain allocations protected.
- Keep provider-specific behavior inside the adapters. One Google connection and one optional iCloud connection are supported. iCloud is read-only. Missing required coverage makes booking unavailable.
- Use the shared configuration schema for owner forms, REST, file import and MCP. Enforce expected revisions, idempotency and authorization on the server. Keep public projections explicit.
- Keep the private UI in English. Provide complete English and Italian guest and homepage copy. Test keyboard interaction, reduced motion, narrow widths and both color modes.
- Use synthetic account, booking and calendar fixtures. Keep credentials, guest records, local paths and raw provider payloads out of source, logs and snapshots.
- Include a changeset for release-relevant changes and tests for changed invariants. Follow the [public release-note policy](docs/release.md#public-release-notes) when writing changesets and other public repository content. Require independent review and passing candidate CI. A functional merge can prepare a version PR. Production publication requires the separate authorization and evidence described in [release management](docs/release.md).
