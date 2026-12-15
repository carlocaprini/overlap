# Third-party notices

Original Overlap code is MIT-licensed. Dependency versions and integrity digests are recorded in the npm lockfile. The build emits license texts for bundled browser and Worker modules under `dist/licenses/`. Preserve those files with redistributed builds.

| Component | Purpose | License / source |
| --- | --- | --- |
| React, React DOM, Vite | Static application and build | MIT · [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) |
| Temporal polyfill | IANA zones and civil dates | ISC · [Source](https://github.com/js-temporal/temporal-polyfill) |
| Zod, MCP TypeScript SDK | Validation, tool schemas, Streamable HTTP | MIT · [Zod](https://github.com/colinhacks/zod) · [SDK](https://github.com/modelcontextprotocol/typescript-sdk) |
| fast-xml-parser | CalDAV response parsing | MIT · [Source](https://github.com/NaturalIntelligence/fast-xml-parser) |
| ical.js 2.2.1 | Calendar and recurrence parsing | MPL-2.0 · [License](licenses/ical-js.txt) · [Corresponding unmodified source package](https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz) |
| fflate | PNG compression | MIT · [Source](https://github.com/101arrowz/fflate) |
| DM Sans, Space Grotesk | Local variable fonts and share-card glyph artwork | SIL OFL 1.1 · [DM Sans notice](licenses/dm-sans.txt) · [Space Grotesk notice](licenses/space-grotesk.txt) |

The card template rasterizes the included font locally. Keep upstream font notices with the atlas and derived artwork. The project includes no external scheduler source or customer calendar fixtures.

The `@nodable/entities` 3.1.0 npm archive omits its license file. The build includes the [MIT notice](licenses/nodable-entities.txt) from the [package's published source revision](https://github.com/nodable/val-parsers/blob/ac48e7ea591da372be023a481875c747535812b3/LICENSE).

The GitHub mark next to the repository link is from [Primer Octicons](https://github.com/primer/octicons) and is distributed with its [MIT notice](licenses/octicons.txt).
