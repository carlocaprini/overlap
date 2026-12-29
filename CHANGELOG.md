# overlap-scheduler

## 0.7.0

### Minor Changes

- 78a543f: <!-- novita -->Set a public in-person location for an invitation, with optional venue and arrival instructions. Guests see these details before booking and in their confirmed appointment.<!-- /novita --> Existing bookings retain their original location. Older software cannot safely run against in-person state; retain a tested pre-feature backup before upgrading.

## 0.6.1

### Patch Changes

- 4291f26: <!-- novita -->

  The homepage now highlights guest booking links and agent-assisted focus time, with clearer calendar coverage and streamlined visuals in English and Italian.
  <!-- /novita -->

## 0.6.0

### Minor Changes

- 3bb6c44: <!-- novita -->Reserve private focus time from the Control Center or an authorized MCP client with separate focus hours and a selected calendar. Focus time is optional; iCloud focus writing is experimental and has not been verified with a real account.<!-- /novita -->

## 0.5.2

### Patch Changes

- 3cf0313: <!-- novita -->Make dates without matching times easier for guests to distinguish in weekly and monthly booking calendars.<!-- /novita -->
- 3cf0313: <!-- novita -->Help search engines discover public home and guide pages.<!-- /novita --> Localized metadata and an installation-specific sitemap help search engines find them. The public demo remains available but is excluded from search indexing.
- 3cf0313: <!-- novita -->Improve service resilience for sign-in, booking management and statistics during high traffic.<!-- /novita -->
- 42b8e30: <!-- novita -->See a concise description of product updates in your dashboard.<!-- /novita -->

  Prepare releases through GitHub version pull requests and simplify recovery.

- 507664b: Add consistent referral tags to the existing localized author and contact links.

## 0.5.1

### Patch Changes

- 03632e2: Improve service resilience for sign-in, booking management and statistics during high traffic.
- a542f1e: Improve discovery of public home and guide pages with localized metadata and an installation-specific sitemap. The public demo remains available but is excluded from search indexing.
- e766563: Make dates without matching times easier for guests to distinguish in weekly and monthly booking calendars.

## 0.5.0

### Minor Changes

- dd7a9c4: Configure a localized calendar event title independently for each booking link.
- 51d3244: Copy weekly availability hours to selected days in the Control Center.
- dc365f2: Send optional, personalized booking confirmations in English and Italian from the host's verified Gmail account. Manage templates, test messages and delivery status in the Control Center. Gmail authorization and delivery have been tested with simulated providers; live account behavior has not yet been verified.
- bcbe36d: Show the installed version and its release notes, and publish version-specific release notes.
- a931027: Compare and edit recurring host and invitation hours together in the Control Center, with one revision-checked save for weekly changes.

### Patch Changes

- 2a752d0: Clarify delegated MCP tool capabilities with conservative discovery annotations and a documented tool inventory.
- f7006b8: Explain Overlap’s scheduling workflows, guest experience and self-hosted model on the bilingual homepage.

## 0.4.0

### Minor Changes

- 3166f30: Show booking link statistics in the Control Center and scoped MCP reports. Collection starts by default on new and existing links, with individual owner controls and a bilingual guest Privacy page.

## 0.3.2

### Patch Changes

- e9967e4: Explain rejected passwords and sign-in delays in the Control Center, and let owners retry loading the dashboard after signing in.
- 39443ad: Reject line breaks when configuring the owner password so the generated credential can be entered in the Control Center.

## 0.3.1

### Patch Changes

- eb64825: Fix owner sign-in when a password manager fills the password field without a change event.

## 0.3.0

### Minor Changes

- 2cdd745: Choose a private meeting URL for a booking link or allow guests to supply their own. Existing links continue to generate Google Meet.

## 0.2.0

### Minor Changes

- c43b1c0: Browse guest availability by week or month with filtered start counts, review the complete appointment interval and download a confirmed appointment for a calendar.
- 99882d2: Show today's Overlap agenda in the host's timezone, surface bookings that need attention and open appointment details directly from the Control Center Overview.

### Patch Changes

- 9bbe860: Return signed-in owners to the Control Center overview when they select the Overlap logo.
- 205751e: Guide operators through connecting a read-only MCP agent, checking calendar health and reviewing invitation changes in the Control Center.
- 22566ac: Show saved guest availability in the Control Center preview and let owners inspect times without booking.

## 0.1.0

### Minor Changes

- 207d5b9: Introduce a self-hosted, single-owner scheduler with personalized English and Italian invitations, calendar conflict checks, a private Control Center and scoped MCP access.

### Patch Changes

- 7e26f18: Improve spacing and grouping in the Control Center, align the weekly schedule editor and fit all sections on narrow screens.
- 7e26f18: Explain booking and self-hosting on the English and Italian homepages, move preferences into the footer and keep the invitation artwork within its panel. Highlight native MCP management and credit the project creator.
- c033462: Preserve the configured custom hostname during Worker upgrades and verify single-domain routing before publication.
- 7e26f18: Make mobile booking times easier to find, protect invitation drafts, explain scheduling conflicts and show calendar readiness in the Control Center. Improve sharing language, agent permission labels, keyboard feedback and display preferences across public pages.

  Unify action, validation and selection styling across the homepage, guides, invitations and Control Center. Give pending and cancelled receipts a distinct treatment.

  Group week navigation with available days and distinguish time-of-day filters from bookable times.
