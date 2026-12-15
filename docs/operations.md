# Operations and recovery

## Authority and failure handling

The host Durable Object stores config, a monotonically increasing revision, shares, provider grants, credential generations, sessions, tokens, audit records, bookings, holds and operation intents. External calendars remain authoritative about their own events. A guest choice does not reserve anything until explicit confirmation.

1. Within one synchronous SQL transaction, check idempotency, policy, host/link capacity and every overlapping half-open hold. Create the pending booking and reserve the buffered interval.
2. Read every required conflict source afresh. Immediately before first external write intent, recheck operation state, authorization, pause, notice and configuration revision.
3. Persist intent, stable event ID and original destination. Perform the network write outside the transaction. Google event ID is independent from the conference request ID.
4. Read the actual event. Verify booking/operation markers, times, attendee, active state and ETag. Only verified effects change confirmed time or release holds. A pending Meet request is independent of appointment confirmation. Poll and repair on the same event.
5. On uncertain response, keep original and tentative allocations and retry observation with a bounded alarm. A negative lookup after a timed-out create does not prove that the event will never arrive. Exhausted attempts surface in **Bookings → Recovery**. The private verification action checks the existing intent again. Investigate provider access and event identity before any manual intervention. An observed external cancellation closes the known appointment. If a Meet check observes a changed time, duration or attendee, the guest sees a review state and the original allocation stays protected. Restore the verified appointment in its original calendar or confirm its cancellation there, then use **Verify provider state** on the booking. There is no force-free operation.

A guest move uses current policy with its original duration and buffer snapshot. Its target must be disjoint from the original protected envelope. A cancellation or Meet repair uses the original destination and conditional ETag. Existing appointments remain manageable during a global pause or failure of an unrelated calendar. Manual edits outside the application can race a complete free/busy check. Overlap cannot provide a distributed transaction across providers.

## Health

An agent with `integrations:read` can report the last recorded check before you contact the providers again. [Check calendar connections from your agent](mcp.md#check-calendar-connections)

The Overview reads local summaries. Under Calendars, review the timestamps, choose required sources explicitly and run a bounded check. Reconnect the original account after authorization failure. Discovering a new calendar never selects it. A confirmed Google write-permission denial blocks the affected destination until its owner role is verified. Free/busy read access alone cannot clear it. A failure confined to a former destination blocks moves there while bookings on a healthy new destination can continue. Provider-directed waits are shown privately under Calendars. Selected or historical calendars needed by active operations cannot be discarded to bypass recovery.

## Backups

An owner can download an authenticated encrypted logical snapshot under **Configuration**. Keep the ciphertext, relevant keyring and configuration version in separate private storage. The snapshot contains sensitive operational data. Keep it out of source, issues, build artifacts and ordinary logs. Confirm that the download completed and record the time and installation privately. Config export alone cannot recover bookings.

Restore is an investigative operation for a fresh isolated installation. Recover the encryption key through a separate private channel. Verify the snapshot integrity, use the protected restore form and explicitly confirm isolation. The import is atomic, pauses booking, disables shares, removes selections and guest access, strips contact data and quarantines unresolved operations. Existing installations reject import. A restored instance cannot accept writes. Never replace a live object or replay requests from a stale snapshot.

For production recovery, establish the latest authoritative ledger, every external event written since the snapshot, outstanding intents, redaction and revocation history, and original destination access. Compare appointment markers, attendee, ETag and instants against the current provider state in authorized isolation. Preserve uncertain allocations. If the post-snapshot history cannot be proven complete, keep quarantine in place and preserve both copies for operator investigation. A clean code rollback against the current compatible object is preferable to replacing state.

## Upgrade and rollback

The candidate uses ledger schema 3 and configuration format 1. The migration from schema 1 or 2 rebuilds ledger constraints in one transaction and records historical destination identities. Invalid rows abort the migration. Older binaries reject schema 3. Roll back only to a binary with verified support for the current ledger. Startup applies migrations transactionally and rejects unknown future schemas. The first release has no deployed predecessor. For each later release, test the actual deployed and rollback binaries with a copy of the supported schema. Keep old API, MCP, client assets, cookies and key IDs while active clients may depend on them. Add columns/tables compatibly first, backfill boundedly, and defer removal until all dependent clients and intents have retired.

Serialize deployment, migrations and recovery. Capture before/after Worker version IDs, asset identity and ledger schema privately. Code rollback does not roll back Durable Object data. A revert is safe only when the older binary understands current data and cannot forget writes or resurrect access. If compatibility is uncertain, pause and retain state. [Worker versions and deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)

The Control Center exports a version 2 archive in authenticated encrypted parts from a consistent SQLite snapshot. The owner browser saves encrypted parts in IndexedDB. After an interruption or quota reset, sign in at the same origin in the same browser and choose Download encrypted backup to resume. A completed download removes the checkpoint. Discard unfinished download clears local progress when a snapshot has expired. Unchanged source rows are read directly and concurrent changes retain their original values until export ends. Restored rows are verified in isolated staging tables and installed atomically. Staging expires after two days of inactivity. An interrupted restore resumes by selecting the same file. Each page is bound to the manifest and its ordinal. The final transaction validates the complete sequence before importing into quarantine. Smaller version 1 archives remain readable. Inspect historical account and calendar identifiers on the authenticated recovery-directory page; append `?offset=100` for the next hundred bookings. Keep all archive parts and the independent recovery key private.

Calendars shows the latest connection check and its last known success independently. An upgraded installation can recover the latter from a previously verified check. An older failed check without recorded success leaves the last success unknown. A Google refresh that explicitly drops required scopes suspends booking until the owner reconnects with the required consent.

Guest management returns HTTP 202 and a polling delay while a change remains unresolved. A completed change returns HTTP 200. Overlap sends a bounded `Retry-After` on HTTP 429 responses. A lost guest management response can be recovered with the same operation identifier and original input.

Guest create replays are scoped to their original draft session. After contact redaction and session expiry, bounded retention sweeps unlink the actor and payload digest on terminal guest operations. The spent request identifier remains reserved. Unresolved operations retain their recovery records. Only calendars used as an actual booking destination enter the historical destination ledger and backup.

Activity records the affected resource and request reference for link edits. Booking changes record prepared and dispatched intent, the first pending observation with its sanitized diagnosis, and the final outcome. A cancelled event with the matching event, booking and operation identifiers can settle an interrupted creation as cancelled. An absent event or an unmarked tombstone keeps the uncertain reservation protected.

The restored activity history includes the importing owner’s successful restore and its local configuration revision. Repeating guest-data removal on an already-redacted appointment leaves the booking version and activity history intact.

An isolated restore discards guest replay fingerprints and actor identifiers together with contact and capability data. It preserves operation IDs, holds and review state for investigation.
