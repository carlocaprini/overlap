# Overlap

**Where our time meets.** Overlap is an open-source scheduler for one host. Guests open a personalized invitation, see available times in their timezone and book without an account. The host manages links, availability, bookings, calendar connections and delegated MCP access in a private Control Center.

The first candidate supports one Google account, an optional iCloud account and multiple selected calendars within each. New events use one owned Google destination. The public homepage and interactive demo run entirely from static assets. Guest screens support English and Italian. The Control Center uses English.

## Try it locally

Use Node.js from `.node-version` with npm. From a clean checkout run

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:8787/> for the homepage, [/demo/](http://127.0.0.1:8787/demo/) for the in-memory demo or [/admin](http://127.0.0.1:8787/admin) for the Control Center. The launcher creates a local password in `.wrangler/synthetic/owner-password` and isolated SQLite storage under that directory. The local fixture calendar records simulated events on loopback. A real Google or Apple account is unnecessary.

To try the full booking flow, open **Calendars**, connect the synthetic calendar, select it as the destination and save. Set host hours under **Availability**, create and enable an invitation under **Links**, then resume bookings on **Overview**. Open the saved invitation in another browser profile.

## Installation

The Worker serves the application and static assets. One SQLite Durable Object coordinates every link. A live installation needs Cloudflare Workers Free, an operator-provisioned password verifier, Turnstile, and an operator-owned Google OAuth client. iCloud is optional. The candidate requires separate live validation before production use.

- [Installation and provider setup](docs/install.md)
- [Configuration and API](docs/configuration.md)
- [MCP tools and permissions](docs/mcp.md)
- [Operations, backup and recovery](docs/operations.md)
- [Security and privacy](SECURITY.md)
- [Release and live validation](docs/release.md)
- [Runtime limits and local measurements](docs/limits.md)

## Development

```sh
npm ci
npx playwright install chromium --only-shell
npm run check
```

On Linux, install browser system dependencies with `npx playwright install --with-deps chromium --only-shell`. The suite runs with generated keys and synthetic calendars. Review the [architecture and contribution guide](AGENTS.md) before changing contracts.

Original code is available under the [MIT license](LICENSE). See [third-party notices](docs/notices.md) for bundled libraries and fonts.
