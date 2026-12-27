export const scopes = [
  "links:read",
  "statistics:read",
  "links:write",
  "availability:read",
  "availability:write",
  "bookings:read",
  "bookings:cancel",
  "integrations:read",
  "calendars:read",
  "calendars:write",
  "settings:read",
  "settings:write",
  "focus:read",
  "focus:write",
] as const;
export type Scope = (typeof scopes)[number];
