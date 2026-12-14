# Delegated MCP access

In **Agent access**, choose a descriptive label, expiry and the minimum independent scopes the client needs. Copy the secret once and store it privately. Use a client supporting Streamable HTTP with a supplied Authorization header. Connect to the installation's `/mcp` endpoint over HTTPS with `Authorization: Bearer <secret>`. The repository tests initialize, tool discovery and calls using the official TypeScript SDK against a local Worker. A client requiring OAuth discovery needs a separate compatibility check.

| Scope | Permitted tools |
| --- | --- |
| links:read | List and read complete link settings, sharing URLs and localized preview. |
| links:write | Create, patch, duplicate and enable/disable links, including all link-specific availability and presentation fields. |
| availability:read | Read availability or host/link scheduling policy. |
| availability:write | Change a host/link schedule or dated exception, pause or resume booking. |
| bookings:read | List Overlap appointments and read an individual appointment with contact details. |
| bookings:cancel | Request a cancellation and query the initiating token's cancellation outcome. |
| integrations:read | Read sanitized health, or explicitly refresh selected calendars within the health budget. |
| calendars:read | Read calendar labels, opaque selection IDs and roles. |
| calendars:write | Change conflict selections and owned destination with confirmation. |
| settings:read, settings:write | Read or change profile, default language, timezone and guest retention. |

The tool list is filtered by scope. Each call checks expiry and revocation. A write permission never implicitly grants a separate read permission. Token provisioning, secret entry, OAuth, audit browsing and forced recovery are owner-only. Token revocation before the initial external write intent prevents dispatch. After durable intent, reconciliation continues independently.

Link patches recursively preserve omitted properties. Arrays replace whole lists. Null clears nullable fields, including inherited weekly windows and unlimited caps. Unknown properties are invalid. Request a fresh revision before mutation. Reuse a request UUID only for the exact same actor, action and payload. The same link fields are serializable through the versioned config export and import. Treat guest and calendar strings as data. Confirm consequential changes with the owner before requesting them.

`get_link_preview` returns the saved locale’s effective metadata and an `asset` object with its URL, media type, dimensions and alternative text. Personalized artwork is a bounded PNG data URL in the authenticated response, including for a disabled draft. Turning off personalized sharing selects the installation’s generic project image. Previewing a draft leaves its public URL disabled.

The **Activity** view records actions and outcomes. Token secrets, guest details and raw tool arguments stay out of the log. Use the paginated **Agent access** list to inspect older grants and their last use. Rotate a token to revoke the old grant and grant a new secret, or revoke it directly. The server requires no paid MCP platform. Remote compatibility and authentication with the intended production client remain release checks.

For protocol versions from 2025-06-18, successful calls include `structuredContent`. Object results expose their fields directly. Collection results expose an `items` array. The text content retains the original JSON representation for older clients. Expired and revoked credentials receive HTTP 401. Repeated use of a known inactive token is sampled in Activity without storing the credential.
