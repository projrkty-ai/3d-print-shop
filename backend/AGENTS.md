# Backend agent guide

## Scope and application boundary

This file applies to the entire backend application. Read [README.md](README.md) for
setup and HTTP endpoints, and [package.json](package.json) before choosing commands.

- This is a Node 22.13+ application: TypeScript ESM, Express 5, MongoDB 7 driver and
  `node:sqlite`, Zod 4, Vitest and Supertest. MongoDB server versions are configured separately.
- Shared types, constants and domain helpers live in `../shared/domain/`; keep backend
  dependencies, tests, assets and server-specific domain rules in this application.
  Do not import frontend application source or introduce a root build requirement.
- Shared helpers have no translator: they get labels and messages from the thin wrappers in
  `src/domain/`. Rules that several applications need belong in `../shared/domain/`, not in copies.
- The integration boundary is HTTP/JSON. For a contract change, identify affected
  consumers, preserve backward compatibility where possible, and explicitly report any
  required frontend updates. Validate each affected application.
- Serve API endpoints and model assets, never storefront or administrator HTML.

## Commands and environment

Run commands from this directory, not the parent directory.

| Purpose | Command |
|---|---|
| Install from lockfile when needed | `npm ci --workspaces=false` |
| Develop (SQLite file, no database server) | `npm run dev` |
| Start local MongoDB for `DATABASE=mongodb` | `docker compose up -d` |
| Target API behavior | `npm test -- src/api.test.ts src/orders.test.ts src/uploads.test.ts` |
| Target domain behavior | `npm test -- src/domain/utils/pricing.test.ts src/domain/utils/plateCustomization.test.ts` |
| Check all server and test types | `npm run typecheck` |
| Backend build gate | `npm run build` |
| Full test suite | `npm test` |
| Offline SQLite suite | `npm run test:sqlite` |
| Production process | `npm start` |

`build` is a type-check, not JavaScript emission; production runs source using the
declared `tsx` runtime. There is no lint script. Do not add a tool just to invent a check.
Install dependencies only when missing or changing manifests; maintain the local lockfile.

Use [.env.example](.env.example) as the configuration reference: the store (`DATABASE`,
`SQLITE_PATH`, `MONGODB_URI`), `PORT` (default 3001), `ADMIN_TOKEN`, `CORS_ORIGINS`, the email
settings and the model search settings. Never read out, commit or log real
credentials/customer data. Do not run `db:seed -- --reset`, prune uploads, or delete a
database/Compose volume against existing data without explicit approval.

`APP_LANGUAGE` selects `en` (default when unset) or `pl`; other values fail explicitly.
Use the local typed `t` helper in `src/i18n.ts` for static client-facing messages, or
`tText` with an entry in `src/i18nText.ts` for fixed messages without parameters.
Never translate identifiers, stored product/customer content or existing order snapshots.
Vitest selects English independently of the app environment; localization tests also
exercise Polish and invalid configuration.

## Where changes belong

| Concern | Entry points |
|---|---|
| Startup, graceful shutdown | [src/index.ts](src/index.ts), [src/runtime.ts](src/runtime.ts) |
| Storage contract, both stores, indexes, migrations | [src/storage/types.ts](src/storage/types.ts), [src/storage/](src/storage/) |
| Locks for catalog and order changes | [src/catalogMutation.ts](src/catalogMutation.ts) |
| App assembly, CORS, limits, static models | [src/app.ts](src/app.ts) |
| Admin authorization | [src/auth.ts](src/auth.ts) |
| HTTP input shape and response errors | [src/schemas.ts](src/schemas.ts), [src/http.ts](src/http.ts) |
| Product/order/upload handlers | [src/routes/](src/routes/) |
| Rich HTML sanitization / description images | [src/description.ts](src/description.ts), [src/routes/mediaFiles.ts](src/routes/mediaFiles.ts) |
| Unified orders and authoritative totals | [src/orders/](src/orders/), [src/domain/orderPricing.ts](src/domain/orderPricing.ts) |
| Status rules, revisions, proofs, inspections, remakes, pinned files | [src/orderWorkflow.ts](src/orderWorkflow.ts), [../shared/domain/orderWorkflow.ts](../shared/domain/orderWorkflow.ts) |
| Log book, status emails, mail delivery | [src/logBook.ts](src/logBook.ts), [src/mail/](src/mail/) |
| Shop rates and catalog pricing | [src/routes/settings.ts](src/routes/settings.ts), [src/currentPricing.ts](src/currentPricing.ts) |
| External model search and downloads | [src/modelSearch/](src/modelSearch/) |
| Printer models, profiles and queues | [src/routes/printerModels.ts](src/routes/printerModels.ts), [src/routes/printers.ts](src/routes/printers.ts), [src/domain/printQueue.ts](src/domain/printQueue.ts) |
| Local JSON/domain types and constants | [src/domain/types.ts](src/domain/types.ts), [src/domain/config.ts](src/domain/config.ts) |
| Pricing, sizing, normalization, validation, snapshots | [src/domain/utils/](src/domain/utils/) |
| API integration coverage | [src/api.test.ts](src/api.test.ts), [src/orders.test.ts](src/orders.test.ts), [src/orderWorkflow.test.ts](src/orderWorkflow.test.ts) |
| Runtime demo assets | [public/models/](public/models/) |

Keep handlers focused on HTTP/auth/persistence. Reuse local domain helpers for business
rules instead of creating a second pricing or normalization path.

Catalog, uploaded-model, external-project and Print on Demand purchases share one order
contract, status set, admin processing, email templates and log book. Preserve source-specific
models and pricing within that contract. Deprecated storefront order endpoints in
`routes/legacyOrders.ts` adapt submissions to unified orders; do not restore separate
admin order stores. Guest tracking, checkout keys, proofs, inspections, remakes and reports
work for every source; price digests, pinned manufacturing files, reorder and product
reviews for catalog items.

Whatever changes an order goes through `mutateOrder`, and whatever changes its status through
`changeStatus`: both the log book and the workflow history get the change, required proofs
and inspections hold, and the revision counts up. A stale `revision` is refused with 409;
requests without one keep working. Moves outside the usual way need a correction with a
reason (`needsCorrection`). Hashes of tracking codes and checkout keys are `OrderSecrets`:
never put them, or print presets for customers, in a response.

Settings retain separate keys (`printSettings`, `emailTemplates`,
`pricing`). SQLite schema 7 and MongoDB preparation migrate legacy orders, settings, products,
email templates and printers without reseeding. A change to the storage contract is made in
both stores. Cover it and migrations in `src/storage/*.test.ts` against both stores (list new
storage-backed test files in `vitest.config.ts`); never migrate existing local data
as part of a code validation run.

## Rules that must remain true

- Parse untrusted input with Zod, then apply business validation. Keep the compile-time
  schema/type equivalence check. Use `HttpError`/`notFound` and the central error handler:
  `{ error, details? }`, appropriate status codes, safe client messages, logged unexpected
  failures. Do not turn errors into empty successful responses.
- Enforce admin permissions server-side for mutations, order reads and session checks.
  Public product reads exclude unpublished products. CORS is not authentication:
  preserve exact-origin allowlisting and upload preflights with Authorization,
  Content-Type and X-File-Name.
- Checkout accepts choices, not authoritative prices or manufacturing placement. Load
  current published products; normalize choices, validate dimensions/text, recompute
  prices and build snapshots from trusted product data. Do not accept client summaries,
  decoration layouts, timestamps, IDs or totals as authoritative.
- A selected multi-plate product is one set: sum volume; dimensions represent maximum
  extent per axis, not side-by-side display width. One scale applies to every plate.
  Quantity counts sets. Engraving, colored engraving and texture fees apply once per set;
  premium filament applies once per filament ID across bodies and lettering.
- Accept legacy `mesh.plate`, absent `selectedPlates` and plates without parts in product
  bodies and stored products (they are completed), and share the root choices with every plate
  when a configuration has no per-plate appearances. New explicit selections must be nonempty,
  distinct and reference real plates.
- Keep measurements in mm and volume in cm3; reuse sizing helpers and existing cent
  rounding. Current dimension bounds are 5-270 mm, quantity 1-20; use constants rather
  than scattering these values.
- Sliced products use per-plate print variants and interpolate measurements within
  administrator-defined scaling bounds. Preserve legacy volume pricing for unsliced
  products. Customer upload slicing is an estimate; server pricing and admin review
  remain authoritative. Reuse print-variant, scaling and order-pricing helpers.
- Catalog prices come from the current shop rates, not stored `basePrice`/`fixedFee`. The
  handling fee applies once per order and belongs to the total and the pricing digest.
- Order snapshots and manufacturing packages must include shop textures (pinned bytes),
  3D lettering and print variants.
- Printer models own shared build dimensions, color limits and profile archives.
  Named workshop printers own queues; preserve queue state validation, estimated
  timing and the one-hour break between prints.
- Orders retain readable per-plate appearance and deep-copied layout snapshots after
  products change. MongoDB `_id` stays internal; API IDs are strings. Preserve unique
  indexes and the bounded retry for order-number collisions.
- Model uploads use raw octet-stream bodies, URL-encoded filenames, a 50 MB limit and the
  store's `modelFiles` (GridFS or SQLite BLOBs).
  JSON bodies have a 10 MB limit; each texture is a validated PNG/JPEG/WebP base64 data
  URL up to 3,000,000 characters. Do not weaken limits or claim full model parsing:
  upload detection is only a lightweight plausibility check.
- Descriptions are plain text unless `descriptionFormat: 'html'` is explicit. Sanitize
  rich HTML on mutations; never store arbitrary iframe markup or permit event handlers.
  `gallery` is carousel-only; inline media stay in the body and also join the carousel.
  Description images use a separate `mediaFiles` bucket, 10 MB raw uploads and
  detected PNG/JPEG/WebP/GIF MIME types. No SVG/video uploads. These public images persist
  immediately and are retained on cancel/removal/deletion because references may be shared;
  administrators may delete one that no saved product or order refers to.
- Replaced uploads get new immutable URLs. Duplicated products may share a file: use
  reference-aware cleanup, not unconditional deletion. Preserve stored relative URLs
  and idempotent migrations; never reseed a populated catalog as an incidental fix.

## Implementation and verification

Use strict TypeScript, `import type`, existing naming/formatting and `node:` built-ins.
Prefer typed guards to `any` or double casts. `null` is meaningful in the JSON contract;
do not globally replace it with `undefined`. Make narrow, complete changes, retain
unrelated edits, and update directly affected documentation.

For a bug, add a regression at the owning layer and run the smallest relevant test set,
then type-check. Changes to startup/auth/schemas/persistence should include API tests;
pricing or compatibility changes also need domain tests. Escalate to the full suite for
broad changes, not automatically for documentation edits.

Storage-backed tests construct `createApp` with in-memory SQLite and isolated
`MongoMemoryServer` data; they do not need the development API or a real database.
The first MongoDB run may need a binary download.
Report download/environment failures rather than substituting production data or
disabling assertions. Verify failure paths, tampering, old records and exact totals,
not just successful HTTP status codes. State what was checked and any remaining limits.
