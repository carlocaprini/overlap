# Overlap

**Where our time meets.** Overlap is an open-source, self-hosted booking service for one host. Manage it in the private Control Center or authorize an agent to use the built-in Model Context Protocol (MCP) server. Your agent can create invitations, adjust availability or check calendar connections. Guests open an invitation, see free times in their own timezone and book without an account. Their confirmation lets them reschedule or cancel. Hosts can generate Google Meet, use an existing meeting URL or let guests supply a link for their appointment.

- [**Try a booking**](https://overlap.carlocaprini.com/demo/) in the interactive demo with simulated availability.
- [**Connect your agent**](docs/mcp.md) to an existing installation and list your invitations with read-only access.
- [**Self-host Overlap**](docs/install.md) with the guided or manual installation.

The first candidate supports one Google account, an optional iCloud account and multiple selected calendars within each. New events use one owned Google destination. The public homepage and interactive demo run entirely from static assets. Guest screens support English and Italian. The Control Center uses English.

Hosts can optionally send a localized booking confirmation from their connected Gmail account. Enable Gmail in Notifications and opt in the desired booking links. Calendar invitations continue independently. Gmail authorization and delivery have been tested with simulated providers; live account behavior has not yet been verified. [Setup](docs/install.md#optional-gmail-confirmations) · [Templates](docs/configuration.md#booking-confirmation-email)

## Try it locally

Use Node.js from `.node-version` with npm. From a clean checkout run

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:8787/> for the homepage, [/demo/](http://127.0.0.1:8787/demo/) for the in-memory demo or [/admin](http://127.0.0.1:8787/admin) for the Control Center. The launcher creates a local password in `.wrangler/synthetic/owner-password` and isolated SQLite storage under that directory. The local fixture calendar records simulated events on loopback. A real Google or Apple account is unnecessary.

To try the full booking flow, open **Calendars**, connect the synthetic calendar, select it as the destination and save. Set host hours under **Availability**, create and enable an invitation under **Links**, then resume bookings on **Overview**. Open the saved invitation in another browser profile.

## Installation

The Worker serves the application and static assets. One SQLite Durable Object coordinates every link. A live installation needs Cloudflare Workers Free, an operator-provisioned password verifier, Turnstile, and an operator-owned Google OAuth client. iCloud is optional. Operators can validate their installation with dedicated test accounts before accepting guests.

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
