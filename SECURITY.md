# Security and privacy

Report suspected vulnerabilities privately through the repository's GitHub security advisories. Use a minimal synthetic example. Calendar grants, guest identities, invitation URLs and management links belong in private channels.

## Trust boundaries

The installation has one owner. Anonymous visitors cannot claim it or reset its password. The operator provisions a salted scrypt verifier with N=32768, r=8 and p=3. Login is rate limited before the KDF and limited to one concurrent verification per host object. Password rotation changes the verifier fingerprint, invalidating existing owner sessions. MCP tokens are separate grants. [Password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

Owner cookies are random, HttpOnly, Secure and SameSite=Lax. The server stores their digests, requires the configured Origin and a session-bound CSRF token for ordinary authenticated mutations, and bounds idle lifetime to a day and absolute lifetime to seven days. Google callback state is single-use, session-bound, expires after ten minutes and binds the PKCE verifier and requested role. The callback never logs the code. Review platform-level request logging on the actual deployment.

Each public invitation has an unguessable sharing key. A slug supplies no authorization. Link presentation and the generated social card are public to holders and crawlers. Third-party caches may keep a preview after disablement. Private screens serve generic metadata and no-store/no-referrer headers. First-party statistics are stored within the installation and enabled by default for each booking link. The owner can switch off individual links. Guests can read the Privacy page from the booking form. See [collection, exclusions and retention](docs/statistics.md). Fonts are served locally. Concurrent submissions of the same draft, request and booking parameters share one verification. A five-minute SQLite record binds the proof digest to the intent digest and a private Siteverify retry UUID. The alarm expires these records and backups omit them. Turnstile uses the provider widget on live confirmation and verifies the action and hostname on the server. [Turnstile verification](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)

A guest's email is supplied by the guest. The MVP cannot prove mailbox ownership. The attendee invitation contains a bearer management link, which other people with event access or a forwarded invitation may obtain. Check actual event sharing, guest settings, fragment preservation and scanner behavior with authorized synthetic accounts before release. Anyone holding that secret can manage the appointment while it is valid. There is no public recovery by email address or request UUID.

The management secret derives from a 256-bit operator key, per-booking random salt and immutable booking ID. The server stores its digest and key ID. The event delivery intent can reconstruct exactly the same secret after a crash. A same-origin POST exchanges the fragment for a short-lived cookie. Scanner GETs never cancel or move appointments. Verified cancellation revokes the capability and leaves only a limited cancellation receipt. Eligible redaction wipes the salt, digest, contact data and management access. Status uses a separate draft session.

Provider credentials use AES-GCM with random IVs and context-bound authenticated data. Dynamic authorization changes fence new writes. Apple requests only follow allowlisted HTTPS CalDAV hosts and validate redirects and resource paths before using credentials. XML entity declarations, unknown recurrence, partial source responses and ambiguous writes fail closed.

## Private focus time

Focus time is opt-in. The owner chooses a write-eligible calendar already selected for conflict checks and grants separate MCP scopes. Focus records and optional objectives are private to authorized callers; no guest invitation, attendee, public link or guest notification is generated. The opaque intent key is stored as a digest, not event content or audit text. Calendar sharing rules still govern visibility of event details. Holds remain protected through uncertain writes and ambiguous provider responses. iCloud focus writing is experimental and has not been verified with a real account.

## Retention and key rotation

Guest contact data defaults to 90 days after meeting end or verified cancellation. The owner can set 1–365 days and perform early redaction for a completed or cancelled booking without unresolved operations. The alarm processes bounded batches. Minimal booking, usage and operation tombstones preserve replay and capacity integrity. Audit history has separate 90-day retention. Treat opaque IDs and hashes as pseudonymous. Keep backups encrypted, access controlled and short-lived. Overlap redaction does not delete copies held by Google, guests or backup operators.

A single base64url key uses the identifier `initial`. For rotation, supply either secret as a JSON keyring with an `active` identifier and a `keys` object mapping identifiers to independent base64url keys. Initially retain the old key under `initial`. New capabilities and ciphertext use the active key. Keep each old key until all its dependent credentials, invitations, recovery operations and retained backups have expired or been deliberately replaced. Losing an active key can prevent reconciliation. Rotate provider secrets through the protected setup flow. Check the original account identity and calendar access.

Review release-specific controls, capacity limits, external calendar races and restore behavior in [operations](docs/operations.md) and [release management](docs/release.md).

## Optional Gmail sending

Owner consent binds the separate, encrypted sending grant to the existing Google subject and verified mailbox. Overlap requests Gmail send permission and email identity, and has no access to the inbox or Sent folder through that grant. Guests receive only their own booking confirmation. Global and per-link switches default to off. Automatic and manual delivery recheck the booking, scoped capability and sender before dispatch. An ambiguous response requires an explicit owner decision because Gmail may already have accepted the message. Templates and grant information stay out of public invitations. Treat the management link in a confirmation with the same care as the one in the Calendar invitation.
