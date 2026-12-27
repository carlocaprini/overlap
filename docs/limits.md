# Capacity and cost assumptions

Target one installation on Workers Free with SQLite Durable Objects. The static homepage and isolated demo use no object reads, but their requests and static asset requests invoke the Worker. There is no mail relay, paid renderer or managed MCP requirement. Operators control their account plan and other workloads.

## Published limits

Checked 13 December 2026. Workers Free lists 100,000 dynamic requests per day, 10 ms Worker CPU, 128 MB memory and 50 subrequests per invocation. Free SQLite Durable Objects list 100,000 requests and 13,000 GB-seconds daily. The daily allowance is 5 million rows read and 100,000 rows written, with 5 GB of total SQL storage. Index updates count toward writes. Exceeding a Free limit can fail operations until reset. Worker invocations, Worker CPU and Durable Object execution are different dimensions. With Worker-first routing, requests for static assets invoke the Worker and count against the Free account's shared daily request allowance. When that allowance is exceeded, Worker-first requests can receive a 429 rather than falling back to static asset serving. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) · [Static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## Reproducible local measurements

Run `npm run benchmark` on the pinned Node version. A synthetic local run measured these elapsed times. Hardware, runtime and cache temperature affect the results.

| Operation                            | Samples |    Median |   Maximum | Output      |
| ------------------------------------ | ------: | --------: | --------: | ----------- |
| Seven-day page spanning a DST change |      10 |   5.17 ms |  22.01 ms | 186 starts  |
| 600 × 315 localized social PNG       |      10 |   5.61 ms |  37.16 ms | 4,246 bytes |
| Bounded CalDAV daily recurrence      |      10 |   0.50 ms |   5.74 ms | 7 intervals |
| Owner scrypt verification parameters |       3 | 261.46 ms | 300.46 ms | 32 bytes    |

A separate synthetic focus run on the pinned local Node version generated 641 starts across eight elapsed days spanning a DST change with eight windows per day: 10 samples, 5.74 ms median and 7.41 ms maximum. A synthetic maximum-source coverage test with 12 selected Google and 12 selected iCloud calendars and three historical guest destinations performed one batched Google FreeBusy read and 12 CalDAV REPORTs. This excludes authentication, recovery, retries and provider latency; an external-move reconciliation can add bounded event-list and verification reads. These local measurements do not establish deployed Worker CPU or provider quotas.

KDF, recurrence and card generation run inside the host object. The thin Worker handles routing and public HTML metadata. Deployed Free CPU, memory, wall time, database rows and provider latency require measurement on the target account. CI uses standard public GitHub-hosted runners and keeps test artifacts ephemeral. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Example traffic model

For 10,000 invitation views/month, model one metadata request, one public projection and one availability page each. Add 10,000 image reads, 500 creates with draft issuance and three status reads each, 100 moves/cancels with status reads, 1,000 admin calls, 2,000 MCP calls and 1,000 alarms. This is roughly 47,000 modeled dynamic calls/month before retries, crawlers, cold starts or burst traffic. The model excludes the additional Worker invocations for static assets; the Free daily allowance is shared across the account, so the monthly dynamic estimate does not establish daily headroom. Each uncached availability page needs a complete Google FreeBusy request and one REPORT per selected Apple calendar. With two Apple calendars and no cache hits, 10,000 pages imply 30,000 provider reads/month before booking writes, token refresh and recovery. No provider quota guarantee follows from this estimate.

Display reads coalesce for 15 seconds; writes always revalidate sources. The maximum is 12 selected sources per provider plus the destination, one Google batch and sequential Apple reports. Responses cap at 512,000 bytes per provider request, Apple redirects at three followed hops, local recurrence at 2,000 occurrences per resource, and public pages at seven guest-local dates. Larger or incomplete input makes booking unavailable. Social images have fixed dimensions, bounded text and 16 cached projections per host. Protected writes retain their holds even if monitoring or recovery reaches a quota.

Measure actual SQLite rows and index writes per route, alarm wakeups, authentication attempts, social image bursts, calendar ACL/revocation churn, encrypted export size and account-wide usage. Establish operational headroom and failure behavior before release. Production capacity and account headroom are unverified.

### Daily SQLite planning example

Budget a peak day at twice average traffic, including 670 invitation views, 670 card reads, 34 creates, seven management operations, 200 admin/MCP calls and 67 alarm runs. Assume five selected sources, 300 relevant holds per availability page and a 10% retry allowance. The following conservative estimates include index maintenance and request budgets.

| Route or task                                  | Daily calls | Estimated reads per call | Estimated writes per call |
| ---------------------------------------------- | ----------: | -----------------------: | ------------------------: |
| Invitation metadata, projection and card       |       2,010 |                       12 |                         4 |
| Availability page                              |         670 |                      350 |                        20 |
| Create, move or cancellation with status reads |          41 |                      700 |                        96 |
| Admin and MCP                                  |         200 |                      400 |                        30 |
| Alarm processing and retention                 |          67 |                    2,000 |                       120 |

The model totals about 552,000 reads and 44,000 writes including retries. A 10,000-row export uses 313 pages of 32 records. Each page persists a cursor. Mutations during export retain the first pre-change image of each affected row. Import writes each page into indexed staging tables and switches tables on completion. A 2 KiB retained booking plus index and operation overhead budgeted at 6 KiB per booking amounts to about 35 MiB for 6,000 bookings, excluding temporary backup copies and audit. Reserve at least twice the live ledger size during backup. Full scans, longer retention, large configuration documents and other installations can materially change these figures. Validate route-level rows, total database size, alarm time and peak-day account usage in the operator dashboard before release.
