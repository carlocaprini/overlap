<div align="center">
  <img src="public/mark.svg" alt="" width="96">
  <h1>Overlap</h1>
  <p><strong>Where our time meets.</strong></p>
  <p>Open-source scheduling for one host, on your own infrastructure.</p>
  <p>
    <a href="https://github.com/carlocaprini/overlap/releases"><img src="https://img.shields.io/github/v/release/carlocaprini/overlap" alt="Latest release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4338CA" alt="License: MIT"></a>
    <a href="https://m8ven.ai/mcp/carlocaprini-overlap-97q3x4?s=readme"><img src="https://m8ven.ai/badge/mcp/carlocaprini-overlap-97q3x4?v=8a01863bc8b6bb6e7f4478e84d451291" alt="M8ven Score"></a>
  </p>
  <p><a href="https://overlap.carlocaprini.com/">Homepage</a> · <a href="https://overlap.carlocaprini.com/demo/">Try the demo</a> · <a href="#features">Features</a> · <a href="#self-host-overlap">Self-host</a> · <a href="#documentation">Documentation</a></p>
</div>

Create booking links for guests and reserve private focus time from the Control Center or an authorized MCP client. Guests choose a time that works for them, without creating an account.

![An Overlap demo invitation showing a week of available times](tests/e2e/visual/guest-1280-en-light.png)

The demo uses simulated availability. It does not create calendar events or send emails.

## Why Overlap?

Scheduling a meeting should be simple for the guest and leave the host in control of their time. Overlap brings your calendars and booking rules together so you can share different invitations for different conversations.

## Features

- **Invitations.** Create independently enabled links with their own fixed duration, availability and presentation. Guest invitations support English and Italian. Generate a Google Meet link, use an existing HTTPS meeting URL, allow a guest to provide one, or specify an in-person location.
- **Availability.** Set weekly hours and date exceptions, minimum notice, booking horizon, start interval and buffers. An invitation can inherit or restrict your general hours. Set daily and weekly limits by meeting count or minutes.
- **Calendars.** Connect one Google account and, optionally, one iCloud account for read-only availability. Choose which calendars to check for conflicts. New appointments go to one owned Google calendar.
- **Focus time.** Opt in to a separate private focus schedule and choose an eligible calendar explicitly selected for conflict checks. Complete calendar coverage is required. Google and iCloud can be focus destinations; iCloud focus writing is experimental and has not been verified with a real account. Provider sharing settings still govern event details.
- **Guest booking.** Guests see times in their chosen time zone, book without an account and can reschedule or cancel through their management link. A confirmed appointment can be downloaded as a calendar file.
- **Confirmations.** Hosts can optionally send localized booking confirmations from a connected Gmail account, enabled in Notifications and per booking link. Calendar invitations continue independently. Gmail authorization and delivery have been tested with simulated providers; live account behavior has not yet been verified. See [setup](docs/install.md#optional-gmail-confirmations) and [templates](docs/configuration.md#booking-confirmation-email).
- **Link statistics.** Review visits, visits reaching the details step, verified confirmations and cancellations. Statistics stay in the installation and are enabled by default for new and upgraded links. The owner can turn collection off per link. Visits are not unique people. Activity under a signed-in owner session is excluded, while activity without that session can count. See [booking link statistics](docs/statistics.md).
- **Agent access.** Use the built-in Model Context Protocol (MCP) server to manage invitations and availability or consult bookings, within the permissions granted by the owner. See [MCP tools and permissions](docs/mcp.md) for client and authentication requirements.

## How it works

1. Connect the calendars Overlap should check and choose the Google calendar for new appointments.
2. Set your general availability and create invitations for the conversations you want to offer.
3. Share an invitation. Your guest chooses an available time and completes the booking.

An invitation's hours can restrict the host's general availability. The times shown also account for calendar conflicts, exceptions, buffers and booking limits.

## Examples

| Invitation   | Example settings                                                                      | Purpose                                          |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Intro call   | 30 minutes on Tuesday and Thursday mornings, with 24 hours' notice                    | Reserve a limited window for first conversations |
| Consultation | 60 minutes, a 15-minute buffer after each meeting, and at most three meetings per day | Leave time between longer appointments           |

These are examples you can configure, not preinstalled templates.

With a compatible agent and the necessary permissions, you can ask “Find a 45-minute focus slot this week,” choose a time and confirm it. Focus time is disabled until configured by the owner. See [configuration](docs/configuration.md#focus-time) and [MCP tools and permissions](docs/mcp.md).

You can also ask:

> Duplicate my consultation invitation, set it to 60 minutes and leave it disabled.

The [MCP guide](docs/mcp.md) explains how to issue a grant and connect a client.

## Try Overlap

### Demo

[Try a booking](https://overlap.carlocaprini.com/demo/) with simulated availability. No calendar event or email is created.

### Run locally

Use the Node.js version in `.node-version` with npm. From a clean checkout run:

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:8787/> for the homepage, <http://127.0.0.1:8787/demo/> for the demo or <http://127.0.0.1:8787/admin> for the Control Center. The launcher writes a local password to `.wrangler/synthetic/owner-password` and uses isolated SQLite storage under that directory. The local fixture calendar records simulated events on loopback. A real Google or Apple account is not needed.

To try the booking flow, open **Calendars**, connect the synthetic calendar, select it as the destination and save. Set host hours under **Availability**, create and enable an invitation under **Links**, then resume bookings on **Overview**. Open the saved invitation in another browser profile.

### Self-host Overlap

Each installation serves one host. A live installation requires Cloudflare Workers with SQLite Durable Objects, an operator-provisioned password verifier, Turnstile keys and a Google OAuth client. iCloud is optional. Account requirements and plan limits apply. Operators can validate their installation with dedicated test accounts before accepting guests.

Read the [installation guide](docs/install.md) for provider setup and the [capacity and cost notes](docs/limits.md) for limits and assumptions. Local synthetic tests do not establish live provider behavior or deployment capacity.

## Documentation

| Task                                   | Guide                                             |
| -------------------------------------- | ------------------------------------------------- |
| Install and configure providers        | [Installation](docs/install.md)                   |
| Configure invitations and availability | [Configuration and API](docs/configuration.md)    |
| Connect an agent                       | [MCP tools and permissions](docs/mcp.md)          |
| Understand link statistics             | [Booking link statistics](docs/statistics.md)     |
| Back up or recover an installation     | [Operations and recovery](docs/operations.md)     |
| Review security and privacy            | [Security and privacy](SECURITY.md)               |
| Understand capacity assumptions        | [Runtime limits and measurements](docs/limits.md) |
| Review release procedures              | [Release management](docs/release.md)             |

## Contributing

Issues and contributions are welcome. Read the [contribution guidance](AGENTS.md) before changing contracts, and use synthetic accounts, calendars and bookings in tests and screenshots.

Use the Node.js version in `.node-version`, then run:

```sh
npm ci
npx playwright install chromium --only-shell
npm run check
```

On Linux, install browser system dependencies with `npx playwright install --with-deps chromium --only-shell`. See [open issues](https://github.com/carlocaprini/overlap/issues) for current work.

## Security

Report suspected vulnerabilities privately through GitHub security advisories. See [SECURITY.md](SECURITY.md) for details.

## License

Original code is available under the [MIT license](LICENSE). See [third-party notices](docs/notices.md) for bundled libraries and fonts.
