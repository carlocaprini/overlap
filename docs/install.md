# Installation

## Local development

From a checkout, use the Node version in `.node-version` and run:

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:8787/> for the homepage, <http://127.0.0.1:8787/demo/> for the demo or <http://127.0.0.1:8787/admin> for the Control Center. The launcher writes the local owner password to `.wrangler/synthetic/owner-password`.

Keep the synthetic directory private. To start over, stop the local server and move `.wrangler/synthetic` to a separate private location, then run `npm run dev` again. The launcher only binds loopback and uses a separate storage directory for each browser test run. The public demo never calls the API.

## Manual installation

1. Choose a reviewed tag or commit. Install the Node version from `.node-version` with its bundled npm (`11.19.0`), then run `npm ci` and `npm run check` after installing Chromium. Inspect the declared dependencies and `wrangler.json`.
2. Select your own Cloudflare Free account. Choose a Worker name and HTTPS workers.dev hostname (or existing domain). Set `PUBLIC_ORIGIN` to that exact origin, without a trailing slash. Keep the SQLite class migration and `HOST`, `ASSETS` and version metadata bindings. Keep request logging disabled. For one custom hostname, export `CUSTOM_DOMAIN_ZONE` with its Cloudflare zone name. The generated configuration binds the exact hostname from `PUBLIC_ORIGIN` to the Worker and disables its workers.dev address and preview URLs. Leave this variable unset for the standard workers.dev installation.
3. Build the static assets and Worker with `npm run build`. The Wrangler invocation in this command is a local dry run. Supply your production HTTPS `PUBLIC_ORIGIN` to the build for absolute canonical and social URLs and the sitemap. Builds without a usable HTTPS origin omit the sitemap and mark public pages noindex; malformed URLs fail the build. The sitemap lists the home and guide pages; the public demo remains accessible but is marked noindex.
4. For an explicitly authorized installation, authenticate Wrangler to the intended account, confirm the account and plan with `npx wrangler whoami`, then export your chosen `PUBLIC_ORIGIN` and `WORKER_NAME` in the same shell and run `npm run build && node scripts/install-config.mjs && npx wrangler deploy --no-bundle --config .build/install.json --keep-vars`. The initial installation starts paused with closed hours and no destination. Restrict operational access to the account owner. Configure the bindings below through the Worker settings or interactive `npx wrangler secret put NAME --config .build/install.json`. Never include secret arguments in shell history.
5. Sign in at `/admin`, set the host profile and timezone, connect and select calendars, configure host availability, create an invitation, and run the live validation checklist using dedicated test accounts before accepting guests.

## Guided provisioning

For an authorized isolated installation, use the [Cloudflare deployment form](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Fcarlocaprini%2Foverlap). Review the fork, Free account, SQLite Durable Object migration and bindings before provisioning. Set the build command to `npm ci && npm run build`, supply the same `PUBLIC_ORIGIN`, `WORKER_NAME` and optional `CUSTOM_DOMAIN_ZONE` as build variables and set the deploy command to `node scripts/install-config.mjs && npx wrangler deploy --no-bundle --config .build/install.json --keep-vars`, and use the same secret and account setup as the manual path. Review or disable automatic builds after provisioning so future upgrades remain explicit. Guided provisioning on a real account is a release gate.

## Private bindings

| Binding                                | Provisioning                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OWNER_VERIFIER                         | Pipe a privately obtained single-line password of 16–256 characters to `node scripts/verifier.mjs` via stdin. Store the resulting salted scrypt verifier as a secret. Use a password manager.                                                                      |
| CREDENTIAL_KEY                         | Generate an independent 32-byte cryptographic key, base64url encoded, for AES-GCM credentials and backups.                                                                                                                                                         |
| CAPABILITY_KEY                         | Generate another independent 32-byte key for revocable guest management capabilities.                                                                                                                                                                              |
| GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET | Web application OAuth client in a project you control, with Google Calendar API enabled.                                                                                                                                                                           |
| TURNSTILE_SITE_KEY, TURNSTILE_SECRET   | A site key for the booking hostname and its private server-side secret.                                                                                                                                                                                            |
| READINESS_TOKEN                        | Generate a separate random 32-byte value. For manual installation, provision it as a Worker secret. Protected publication uses the same-named production environment secret and binds it on the first upload. It authorizes only the read-only installation check. |
| PUBLIC_ORIGIN                          | Exact HTTPS origin for production. The application rejects other origins.                                                                                                                                                                                          |

Generate each symmetric key separately with `node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'` in a private terminal. Keep independent encrypted recovery copies. Production must never set `LOCAL_FIXTURES`. Local mock bindings also require a loopback origin.

## Google

Register the exact redirect URI `https://<your-host>/api/v1/google/callback`. Configure the OAuth audience appropriate for your own installation. The setup flow requests offline access and consent, verifies a stable account subject, and keeps the refresh token on the server. The read-only role requests OpenID, calendar list read and events free/busy. Explicitly enable destination writes to request events on owned calendars. Choose one owned destination and select additional calendars for conflict checks. Reconnect uses the same account identity.

External OAuth applications in testing can receive short-lived refresh tokens. Check your consent mode, audience restrictions and applicable verification requirements. Test refresh with the actual grant after the relevant expiry window before declaring the installation operational. [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) · [OAuth token expiry](https://developers.google.com/identity/protocols/oauth2#expiration)

### Optional Gmail confirmations

Enable the Gmail API in the same Google Cloud project as Calendar. In Control Center → Notifications, authorize the account already connected to Calendar. Overlap requests OpenID, verified email identity and Gmail send permission. It checks a refreshed token before saving the encrypted sending grant. Mail authorization, templates and per-link switches are optional. Local disconnect removes the sending credential. Revoking the application through Google can also revoke Calendar access.

For a personal installation, check Google's personal-use verification exception and the OAuth consent screen audience. External projects in Testing may receive refresh tokens that expire after seven days. The default Standard Tier has no Google Cloud usage charges. Gmail account sending limits and API throttling still apply. Overlap does not enroll projects in a billing tier. Verify consent, refresh after expiry, EN/IT rendering and Calendar invitations on an authorized test account before claiming live compatibility. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Verification exceptions](https://support.google.com/cloud/answer/13464323) · [Gmail quotas](https://developers.google.com/workspace/gmail/api/guides/quotas)

## Optional iCloud

Create an app-specific password using an Apple Account with two-factor authentication. Enter it only in the authenticated **Calendars** form. Discovery follows authenticated CalDAV principal and calendar-home-set responses on allowed Apple HTTPS hosts. Select the calendars to check, including shared calendars as needed. Verify access after sharing changes. Revoke the app-specific password with Apple to invalidate external access. [Apple app-specific passwords](https://support.apple.com/en-us/102654)

To use iCloud as the optional focus destination, first select the calendar for conflict coverage, then use **Focus time** to verify selected-calendar coverage, explicitly verify iCloud focus-write access and choose it. Overlap checks current CalDAV privileges and strong conditional-write evidence for managed focus events. This is separate from guest booking writes, which remain on Google. iCloud focus writing is experimental and has not been verified with a real account; synthetic protocol tests do not establish provider compatibility or notification behavior.

## Troubleshooting

A missing verifier disables login. A missing destination or incomplete selected calendar read closes booking. Owner login and cancellation of an existing appointment are independent of unrelated calendar availability. Check timestamped health, grant identity and calendar selection before retrying. Changing a destination affects new appointments only. Keep the original account available for appointments and unresolved operations.

## Connect your first agent

Once you can sign in to the Control Center, [connect your agent and list your booking links](mcp.md). You can try the read-only walkthrough before creating your first invitation or connecting a calendar.

## Owner password recovery

If you cannot sign in, choose a new single-line password of 16–256 characters and generate a fresh verifier with `node scripts/verifier.mjs`, supplying the password privately on standard input. The script accepts one optional final LF or CRLF from standard input and preserves spaces in the password. If your existing credential contains a line break, use this procedure to replace it. Replace `OWNER_VERIFIER` through the Worker secret settings or the interactive secret provisioning command described above. Follow your installation's authorized deployment procedure to activate the change. Never put the password or verifier in command arguments, shell history, support requests or logs. Changing the verifier invalidates existing owner sessions; sign in again with the new password.

If sign-in still fails, verify that the intended installation and secret are active, reload the Control Center to obtain current assets, and try manual entry or reselect the saved password. The login form sends spaces and other characters as entered. Repeated attempts can trigger rate limits; wait before retrying. Do not share passwords, verifiers, cookies or tokens when seeking help.
