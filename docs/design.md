# Visual system

Two radius-44 circles centered at (56,55) and (104,55) form the project mark. Clip the second circle to the first to render the raspberry intersection. Allow at least a quarter diameter of clear space around standalone artwork. Use the SVG at small sizes, keep equal diameters and avoid recoloring the project mark when an invitation selects a different accent.

Space Grotesk provides headings and the wordmark. DM Sans provides body and controls. Both ship as local Latin variable fonts with English and Italian coverage. Browser components share semantic canvas, surface, text, muted, primary, focus, tint and border roles. System mode tracks the OS; the light/dark selector stores only the display choice. Link theme schema v1 accepts indigo, apricot, raspberry and plum.

Primary actions have a solid fill, selected tabs expose their state to assistive technology, and keyboard focus uses a visible offset outline. The guest summary stacks above the slot picker on narrow screens. Confirmation motion converges the two circles after a newly verified result. Restored status uses the static mark. Reduced motion removes animation and transition time.

Share-specific copy falls back to the invitation copy in the requested language before using the alternate locale. Social cards combine a bounded title, public host display name, duration and a first-party geometric template. The build-time font atlas covers Latin text; unsupported glyphs have a visible fallback. Card variants and alt text are configurable per locale. `node scripts/brand.mjs` regenerates the canonical project imagery and font atlas. Browser regression fixtures cover phone, tablet and desktop layouts in English and Italian. Separate image comparisons cover loading, empty, unavailable and paused invitations, persisted booking and Meet states, and owner health and policy.

Use the semantic primary fill for a selected appointment time. Keep the time-of-day filter in one segmented control. Place week navigation beside the date range, above the available days. Mark the active day with an underline and show its times in a separate grid. Secondary buttons and inputs share a control border and radius. Destructive controls retain explicit action labels and a danger outline. Field errors and validation summaries use the same danger color. Warning and informational notices use a leading rule with explanatory text. The overlapping discs on a receipt indicate a confirmed booking.

## Public homepage content

The homepage communicates Overlap’s value and how it works. Present the core guest booking and authorized MCP focus-time journeys prominently, with clear, complete English and Italian copy. Describe material limitations in context and make no unsupported claims about customers, usage or capabilities. Keep copy and metadata aligned with released behavior.

Choose a few deliberate, legible, high-quality visuals of representative product journeys. Avoid redundant examples and unpolished administration views. Marketing captions, image descriptions and calls to action should describe the product rather than label content as synthetic, simulated or test data. Continue using synthetic data for screenshots and tests. Identify the demo as a demo and explain its functional limitations in the demo itself.

Preserve the visual system, accessible interaction and responsive layouts. After relevant feature releases, review homepage editorial content, visual selection and both localized versions for accuracy and clarity.

## Guest date discovery

The week is the default view. Each date shows the number of eligible start times for the selected time of day. A checked zero is muted and cannot be selected; it refers to the current filter. Dates outside the booking window are also muted and marked ×. The month distinguishes unchecked dates (?) and checks in progress (…). Selecting an unchecked date reads one seven-day interval. Opening or paging through months does not initiate a calendar scan. A guest can change time from the details screen and keep their contact fields in memory.

The receipt shows both ends of the appointment in the guest’s timezone. A confirmed booking can be downloaded as a local calendar file. The guest page checks the scoped receipt before each download so a move or cancellation in another tab is respected. The file uses the same UID after a move. The interactive demo performs this check locally. Its localized summary is generic and excludes guest data and the management link.

For a usability session, ask a guest on a phone to pick the first eligible time, then to find an afternoon appointment two weeks ahead and correct its timezone before confirming. Ask them to explain the difference between a zero and a question mark, and when they would use the calendar download. Measure time and errors with participants.
