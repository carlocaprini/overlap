# Capacity and cost assumptions

Target one installation on Workers Free with SQLite Durable Objects. The static homepage and isolated demo use no object reads. There is no mail relay, paid renderer or managed MCP requirement. Operators control their account plan and other workloads.

## Published limits

Checked 13 December 2026. Workers Free lists 100,000 dynamic requests per day, 10 ms Worker CPU, 128 MB memory and 50 subrequests per invocation. Free SQLite Durable Objects list 100,000 requests and 13,000 GB-seconds daily. Storage also has row-read, row-write and volume limits. Exceeding a Free limit can fail operations until reset. Static asset requests, Worker CPU and Durable Object execution are different dimensions. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) · [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## Reproducible local measurements

Run `npm run benchmark` on the pinned Node version. A synthetic local run measured these elapsed times. Hardware, runtime and cache temperature affect the results.

| Operation | Samples | Median | Maximum | Output |
| --- | ---: | ---: | ---: | --- |
| Seven-day page spanning a DST change | 10 | 5.17 ms | 22.01 ms | 186 starts |
| 600 × 315 localized social PNG | 10 | 5.61 ms | 37.16 ms | 4,246 bytes |
| Bounded CalDAV daily recurrence | 10 | 0.50 ms | 5.74 ms | 7 intervals |
| Owner scrypt verification parameters | 3 | 261.46 ms | 300.46 ms | 32 bytes |

KDF, recurrence and card generation run inside the host object. The thin Worker handles routing and public HTML metadata. Deployed Free CPU, memory, wall time, database rows and provider latency require measurement on the target account. CI uses standard public GitHub-hosted runners and keeps test artifacts ephemeral. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Example traffic model

For 10,000 invitation views/month, model one metadata request, one public projection and one availability page each. Add 10,000 image reads, 500 creates with draft issuance and three status reads each, 100 moves/cancels with status reads, 1,000 admin calls, 2,000 MCP calls and 1,000 alarms. This is roughly 47,000 dynamic calls/month before retries, crawlers, cold starts or burst traffic. Each uncached availability page needs a complete Google FreeBusy request and one REPORT per selected Apple calendar. With two Apple calendars and no cache hits, 10,000 pages imply 30,000 provider reads/month before booking writes, token refresh and recovery. No provider quota guarantee follows from this estimate.

Display reads coalesce for 15 seconds; writes always revalidate sources. The maximum is 12 selected sources per provider plus the destination, one Google batch and sequential Apple reports. Responses cap at 512,000 bytes per provider request, Apple redirects at three followed hops, local recurrence at 2,000 occurrences per resource, and public pages at seven guest-local dates. Larger or incomplete input makes booking unavailable. Social images have fixed dimensions, bounded text and 16 cached projections per host. Protected writes retain their holds even if monitoring or recovery reaches a quota.

Measure actual SQLite rows and index writes per route, alarm wakeups, authentication attempts, social image bursts, calendar ACL/revocation churn, encrypted export size and account-wide usage. Establish operational headroom and failure behavior before release. Ordinary single-host use can fit Free under the modeled assumptions. Production capacity is unverified.
