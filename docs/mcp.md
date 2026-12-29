# Delegated MCP access

## List your booking links

Start with an existing Overlap installation and access to its Control Center. This walkthrough gives Codex CLI permission to read your invitations. It works even when you have no calendars or invitations yet.

1. In **Control Center → Agent access**, enter **Invitation reader** under **Token name** and **7** under **Valid for days**. Select only `links:read` and choose **Issue token**. Copy the secret while **Copy this token now** is visible.
2. On the machine running Codex, supply the token through a private environment variable. In Bash, paste it at the hidden prompt below. Start Codex from this shell so it inherits the variable.

   ```bash
   read -rs -p 'Overlap token: ' OVERLAP_MCP_TOKEN
   echo
   export OVERLAP_MCP_TOKEN
   ```

3. Add this server entry to your Codex `~/.codex/config.toml`. Replace the example hostname with your installation’s hostname. Codex uses Streamable HTTP and sends the variable’s value as a bearer token in the Authorization header. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)

   ```toml
   [mcp_servers.overlap]
   url = "https://booking.example.invalid/mcp"
   bearer_token_env_var = "OVERLAP_MCP_TOKEN"
   ```

4. Start a new `codex` session. Codex initializes the connection and requests the tool list. Enter `/mcp` to inspect the active server. Under `overlap` you should find `list_booking_links`, `get_booking_link`, `get_share_links` and `get_link_preview`. Overlap filters discovery by the grant’s scopes and checks permission again on every call. Write tools require a separate scope.
5. Ask **“List my booking links without changing anything.”** Codex can call `list_booking_links` with `{}`. The response contains the current revision and a page of links. Each link has an ID and its saved configuration. For example, a response with one invitation might contain the following fields (excerpt).

   ```json
   {
     "revision": 2,
     "links": [
       {
         "id": "00000000-0000-4000-8000-000000000001",
         "config": { "duration": 30, "enabled": false }
       }
     ]
   }
   ```

   On a new installation, `{"revision":1,"links":[]}` is a successful response. If you have more than the default page of 20 invitations, ask the agent to read the next page using `offset`.

6. Return to **Control Center → Agent access** and reload the list. Find **Invitation reader** and its **Last used** time. Choose **Revoke** on that grant and confirm when you want to end access. Use **Next** to find older grants.

**Verified client.** Codex CLI 0.172.0 with a clean configuration initialized, discovered the four read tools and called `list_booking_links` against a synthetic local Worker over loopback HTTP using the bearer environment variable. The first call returned an empty list. After the owner created a synthetic invitation, the same call returned its saved settings. The Control Center showed the grant’s last use, and the revoked token received HTTP 401. The repository also tests Streamable HTTP with the official TypeScript SDK (`@modelcontextprotocol/sdk` 1.32.2) against a local Worker. Hosted HTTPS connectivity with the intended remote client remains a release check. Overlap accepts owner-issued bearer tokens. An OAuth-discovery-only client cannot complete this connection flow.

## Verify locally

Run `npm ci`, install the pinned Playwright Chromium headless shell, then start `npm run dev`. The local Worker uses isolated synthetic state and writes its generated owner password to a private local file; see [local development](https://github.com/carlocaprini/overlap#try-it-locally) for setup. Use the walkthrough above with `http://127.0.0.1:8787/mcp`, issue a synthetic `links:read` grant, initialize the client, inspect its four tools, call `list_booking_links`, and revoke the grant. A subsequent call with the revoked grant must fail. Do not copy the password or token into evidence. The automated end-to-end coverage in `tests/e2e/access.spec.ts` exercises scoped discovery, calls and revocation on synthetic Workers; `npm run check` includes it. These local checks do not establish hosted connectivity or provider behavior; those remain separate validation.

`OVERLAP_TEST_PASSWORD` is used by Playwright and local synthetic test/fixture scripts to supply the temporary owner login password. The regular `npm run dev` generates its own password; the production Worker does not read this variable. It is not an MCP server credential or a prerequisite for connecting an MCP client. The test configuration generates a random value when one is not supplied. Never publish its value.

## Everyday tasks

Issue a grant with the listed permissions for each task. Use its secret in the client environment and start a fresh session to discover the available tools.

### Check calendar connections

**Ask** “Check the last recorded health of my calendar connections.” With `integrations:read`, the agent calls `get_integration_health` with `{}` and reports the recorded status, last check (`checked`) and last successful check (`lastSuccess`) where available. If the record predates a reconnection or you need to verify access now, explicitly ask for a fresh check. The same tool accepts `{"refresh":true}` and checks the configured calendars within the health-check budget.

### Find Thursday morning times

**Ask** “Which times does my consultation invitation offer this Thursday between 09:00 and 12:00 in Europe/Rome?” Grant `links:read` and `availability:read`. The agent finds the invitation ID with `list_booking_links`, resolves Thursday’s date in Europe/Rome and calls `get_availability` with that ID and the morning’s `from` and `to` instants in UTC milliseconds. It can display the eligible starts in Europe/Rome or report an empty slot list. Reading availability leaves those slots open for booking.

### Reserve private focus time

First configure and enable Focus time in the owner Control Center. Explicitly select a connected calendar for conflict coverage, verify that coverage and choose an eligible write destination. Grant `focus:read` to inspect availability and blocks and `focus:write` to create, move or cancel managed blocks. Neither scope grants calendar selection, guest access or settings changes. An existing grant does not acquire these permissions automatically.

Ask “Find a 45-minute focus slot this week.” The agent calls `get_focus_availability` with UTC-millisecond `from` and `to` (at most eight elapsed days) and `duration: 45`, then shows the returned starts. After you select one, `create_focus_block` takes that exact `start`, `duration`, the returned `revision`, a fresh `request` UUID, and optional `title`, `objective` and `intentKey`. For example, the shape is:

```json
{
  "start": 1799053200000,
  "duration": 45,
  "title": "Focus time",
  "objective": "",
  "intentKey": "synthetic-block-1",
  "revision": 12,
  "request": "00000000-0000-4000-8000-000000000001"
}
```

The dates, revision and UUID above are synthetic; use a current returned slot and revision. Availability is not a reservation. The returned operation can be pending or require review; use `get_focus_operation_status` with its `operationId`, or replay the exact request with the same UUID and payload. The `intentKey` is an opaque stable identifier for one intended block, not a task description. A matching key and semantic payload returns the retained block across grants, including after cancellation; use a distinct key for another intended block. Deduplication is bounded by the host retention period for terminal records and persists while unresolved.

Use `list_focus_blocks` and `get_focus_block` for managed blocks. `reschedule_focus_block` requires block ID, exact new start, version, revision and request UUID. `cancel_focus_block` requires the same identifiers and `confirmed:true`. These tools cannot address arbitrary provider events. Focus events have no attendees, guest link, invitation or conference; calendar sharing settings still govern event details. iCloud focus writing is experimental and has not been verified with a real account.

### Make a disabled 60-minute copy

**Ask** “Duplicate this invitation, set it to 60 minutes and leave it disabled.” Grant `links:read` and `links:write`. Identify the source with `list_booking_links` and pass its ID and the current revision to `duplicate_booking_link`. The copy starts disabled. Pass the copy’s returned `data.id` and the returned revision to `update_booking_link` with `patch: {"duration": 60}`. Use a fresh request UUID for each operation. In **Control Center → Links**, open the copy marked **60 minutes · Disabled** to verify its settings before deciding whether to enable it.

## Tool inventory

The catalog in `src/mcp/tools.ts` defines the descriptions, required scopes and annotations; `src/mcp/transport.ts` filters that catalog for the grant and constructs `tools/list`. The inventory lists every delegated MCP tool; a grant discovers only its authorized subset. The owner-only `set_statistics_collection` catalog entry is used by the private owner interface, not delegated MCP grants. The catalog uses an internal registration helper, so looking only for SDK registration calls does not find its tools. We have not established why a particular external scanner missed them.

Effects summarize MCP hints, not authorization. `write` includes operations that may update integration state even when their purpose is reading. `external` means a call can interact with a calendar provider; `local` describes tool effects, not the network connection to this server. These are conservative across all inputs. Configuration changes require a current revision and a request UUID; replaying the identical request safely recovers its result, but that does not make a new operation inherently idempotent.

<!-- mcp-inventory:start -->

- `get_focus_availability` (`focus:read`): Read private focus availability; calendar coverage is checked and no time is reserved. Hints: write; destructive; not inherently idempotent; external.
- `list_focus_blocks` (`focus:read`): List managed private focus blocks with bounded pagination. Hints: read; non-destructive; idempotent; local.
- `get_focus_block` (`focus:read`): Read a managed private focus block. Hints: read; non-destructive; idempotent; local.
- `get_focus_operation_status` (`focus:read`): Read a managed focus operation and its current status. Hints: read; non-destructive; idempotent; local.
- `get_focus_operation_status` (`focus:write`): Read a managed focus operation and its current status. Hints: read; non-destructive; idempotent; local.
- `create_focus_block` (`focus:write`): Reserve a selected focus time; provider completion may remain pending. Hints: write; non-destructive; not inherently idempotent; external.
- `reschedule_focus_block` (`focus:write`): Move a managed focus block; provider completion may remain pending. Hints: write; destructive; not inherently idempotent; external.
- `cancel_focus_block` (`focus:write`): Cancel a managed focus block after explicit confirmation. Hints: write; destructive; not inherently idempotent; external.
- `cancel_booking` (`bookings:cancel`): Request cancellation after explicit confirmation. Provider completion can be pending or uncertain; check the cancellation status using the same request UUID. Hints: write; destructive; not inherently idempotent; external.
- `create_booking_link` (`links:write`): Create a link with explicit settings. Hints: write; non-destructive; not inherently idempotent; local.
- `duplicate_booking_link` (`links:write`): Copy settings to a new disabled invitation. Hints: write; non-destructive; not inherently idempotent; local.
- `get_availability` (`availability:read`): Read eligible UTC starts in an interval of at most eight days; may check calendar providers and update connection state. Hints: write; destructive; not inherently idempotent; external.
- `get_availability_policy` (`availability:read`): Read host or link availability policy. Hints: read; non-destructive; idempotent; local.
- `get_booking` (`bookings:read`): Read an Overlap booking. Hints: read; non-destructive; idempotent; local.
- `get_booking_link` (`links:read`): Read complete saved link settings. Hints: read; non-destructive; idempotent; local.
- `get_cancellation_status` (`bookings:cancel`): Read only your own cancellation outcome. Hints: read; non-destructive; idempotent; local.
- `get_host_settings` (`settings:read`): Read the host profile and retention policy. Hints: read; non-destructive; idempotent; local.
- `get_integration_health` (`integrations:read`): Read connection health; refresh checks selected calendars, consumes a health budget and can update connection state. Hints: write; destructive; not inherently idempotent; external.
- `get_link_preview` (`links:read`): Preview localized public sharing settings. Hints: read; non-destructive; idempotent; local.
- `get_link_statistics` (`statistics:read`): Compare link statistics or read a link's daily event counts. Days follow the host timezone at collection; active is a current snapshot. Hints: read; non-destructive; idempotent; local.
- `get_share_links` (`links:read`): Read localized invitation URLs. Hints: read; non-destructive; idempotent; local.
- `list_booking_links` (`links:read`): List saved booking links. Hints: read; non-destructive; idempotent; local.
- `list_bookings` (`bookings:read`): List bookings with bounded pagination. Hints: read; non-destructive; idempotent; local.
- `list_calendar_connections` (`calendars:read`): List connected calendars and their selection. Hints: read; non-destructive; idempotent; local.
- `remove_availability_override` (`availability:write`): Change a dated availability exception. Hints: write; destructive; not inherently idempotent; local.
- `set_availability_override` (`availability:write`): Change a dated availability exception. Hints: write; destructive; not inherently idempotent; local.
- `set_booking_link_status` (`links:write`): Enable or disable new bookings. Hints: write; destructive; not inherently idempotent; local.
- `set_booking_pause` (`availability:write`): Confirm a host-wide pause or resume. Hints: write; destructive; not inherently idempotent; local.
- `update_availability_policy` (`availability:write`): Replace a host or link schedule and limits. Hints: write; destructive; not inherently idempotent; local.
- `update_booking_link` (`links:write`): Patch link settings. Omitted top-level fields retain their values. Supplying confirmationEmail replaces the entire email policy. To toggle sending and preserve translations, read the current policy with get_booking_link and send it back with enabled changed. Hints: write; destructive; not inherently idempotent; local.
- `update_calendar_selection` (`calendars:write`): Confirm a change to conflict calendars and destination. Hints: write; destructive; not inherently idempotent; local.
- `update_host_settings` (`settings:write`): Update host settings. Hints: write; destructive; not inherently idempotent; local.

<!-- mcp-inventory:end -->

The local inventory test compares this inventory to scoped `tools/list` responses. Annotations are advisory and do not enforce permissions; the server checks the grant separately for discovery and every call.

## Permissions and token management

| Scope                         | Permitted tools                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| links:read                    | List and read complete link settings, sharing URLs and localized preview.                                            |
| links:write                   | Create, patch, duplicate and enable/disable links, including all link-specific availability and presentation fields. |
| availability:read             | Read availability or host/link scheduling policy.                                                                    |
| availability:write            | Change a host/link schedule or dated exception, pause or resume booking.                                             |
| bookings:read                 | List Overlap appointments and read an individual appointment with contact details.                                   |
| bookings:cancel               | Request a cancellation and query the initiating token's cancellation outcome.                                        |
| focus:read                    | Read private focus availability, managed blocks and operation status.                                                |
| focus:write                   | Create, move or cancel managed focus blocks and read operation status.                                               |
| integrations:read             | Read sanitized health, or explicitly refresh selected calendars within the health budget.                            |
| calendars:read                | Read calendar labels, opaque selection IDs and roles.                                                                |
| calendars:write               | Change conflict selections and owned destination with confirmation.                                                  |
| settings:read, settings:write | Read or change profile, default language, timezone and guest retention.                                              |

Read and write scopes are independent. In **Agent access**, **Rotate** replaces the secret and revokes the previous grant. Update the client environment and restart the client. **Revoke** immediately ends the grant’s authority for new work. Overlap continues to reconcile operations with an already recorded external write intent.

The built-in server requires no paid MCP platform. Only the owner can connect providers, enter secrets, issue or revoke grants, inspect audit history and request forced recovery. In **Activity**, the owner can inspect actions and outcomes. Token secrets, guest details and raw tool arguments stay out of the log. Treat guest and calendar text as data. Confirm consequential changes with the owner.

`get_host_settings` and `update_host_settings` expose `confirmationEmail` with `settings:read` and `settings:write`. Link tools accept the optional per-link `confirmationEmail` with `links:read` and `links:write`. When supplied in a patch, that field replaces the link’s entire email policy, so removing a language override restores inheritance. Booking reads include a sanitized delivery state, reason and revision. The Control Center owner session performs Gmail authorization, disconnect, test and resend.

## Protocol and troubleshooting

Overlap accepts MCP requests at the origin-root `/mcp`. For protocol versions from 2025-06-18, successful calls include `structuredContent`. Object results expose their fields directly. Collection results expose an `items` array. The text content retains the original JSON representation for older clients.

- **HTTP 401.** Check the named grant’s expiry and revocation status in **Agent access**. Issue a new grant with the required scopes if the old one expired or was revoked. Replace the private environment value, start a new client session and repeat the read-only call. Repeated use of a known inactive token is sampled in **Activity**.
- **Stale edit.** If a write returns `stale_revision`, read the current settings and revision (for a link, use `get_booking_link`). Compare the saved values with the intended change. If the change still applies, submit the revised edit with the current revision and a new request UUID.
- **Lost write response.** If the outcome is unknown, replay the identical tool call with the original grant, request UUID, revision and payload. The saved result identifies the operation that already succeeded. Changing the payload while reusing its UUID causes a conflict.

Link patches recursively preserve omitted properties except inside a supplied `confirmationEmail` policy. To disable sending and keep translations, read the current link with `get_booking_link` and construct the patch as `{ confirmationEmail: { ...link.config.confirmationEmail, enabled: false } }`. Submit it with the revision from that read and a fresh request UUID. Omitting a language from the replacement policy restores inheritance for that language. Arrays replace whole lists. Null clears nullable fields, including inherited weekly windows and unlimited caps. Unknown properties are invalid. The same link fields are serializable through the versioned config export and import.

`get_link_preview` returns the saved locale’s effective metadata and an `asset` object with its URL, media type, dimensions and alternative text. Personalized artwork is a bounded PNG data URL in the authenticated response, including for a disabled draft. Turning off personalized sharing selects the installation’s generic project image. Previewing a draft leaves its public URL disabled.

Link creation and updates accept the same meeting settings as the configuration file. For example, set a custom default with `{"method":"custom_url","url":"https://room.example.invalid/session","allowGuestOverride":true}`. Reading a private custom URL requires `links:read`, including in mutation and replay responses. Patch individual meeting settings as needed. Selecting generated Meet clears the stored default URL. Authorized booking details include `meeting.method`, `meeting.source` and the verified join URL when available. The legacy `meet` field identifies generated Google Meet rooms.

For an in-person link, provide a complete meeting object such as `{"method":"in_person","venue":"Example Hall","address":"1 Example Street","instructions":"Use the side entrance"}`. These details are visible to anyone opening the invitation and may be shared by calendar recipients; never include secrets. To change an existing in-person link to another method, send a complete replacement meeting object and `acknowledgeMeetingTransition: true` with the current revision. Omitting the meeting patch preserves it. A write-only grant does not return the configured location. Authorized booking reads show the saved location only for an active, verified booking.

## Booking link statistics

A token with `statistics:read` can call `get_link_statistics`. The optional `period` is `7` (default), `30` or `all`. Omit `id` to compare links, or pass a stable link UUID for daily counts. Pass the returned `next` date as `before` to read older daily rows. The response includes the host timezone, each link’s collection setting and measurement availability, period counts and ratios, and the current active snapshot. For a selected link, the report also includes its first enablement time and up to 32 overlapping measurement windows (most recent first). For a 7- or 30-day report, `from` and `until` are inclusive host calendar dates. Both are null for `all`, which includes every measured host date even if a timezone change moved the host clock back to the previous day. Unmeasured period counts are null. A null ratio means the period is unmeasured or has no visits. This scope grants read access to aggregates and link titles. See [booking link statistics](statistics.md).
