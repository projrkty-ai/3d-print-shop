# PrintForge backend

Express/MongoDB application. No React, Three.js, frontend source imports or HTML hosting.
Shared types, constants, pricing and domain helpers live in `../shared/domain/`; the
backend remains authoritative by validating choices and recalculating prices from trusted
product data. Keep `shared/domain/` alongside the backend at build and runtime.

Requires Node 22+ and MongoDB.

```bash
npm ci
cp .env.example .env
# Set a unique ADMIN_TOKEN; for example generate it with:
# node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
docker compose up -d
npm run dev
```

- `npm test`: API integration tests using in-memory MongoDB, plus domain unit tests.
- `npm run build` / `npm run typecheck`: check the server, shared source and tests.
- `npm start`: production server, running TypeScript with the declared `tsx` dependency.
- `npm run db:seed`: seed an empty catalog; `npm run db:seed -- --reset` explicitly
  replaces demo products, not orders.

Configuration: `MONGODB_URI`, `PORT` (3001), `ADMIN_TOKEN` and `CORS_ORIGINS` (comma-separated
exact HTTP(S) origins). Production requires `ADMIN_TOKEN`; development generates a
temporary key if omitted. Never expose the key in frontend build variables. The included
Compose project retains the development MongoDB volume.
`PORT` must be an integer from 1 to 65535; origins and port are checked before MongoDB
is opened. Shutdown drains active requests before closing MongoDB, with a ten-second
deadline for stalled connections. Startup failures close the MongoDB client.

`APP_LANGUAGE` selects static API/validation messages, Zod's built-in messages, number
formatting and labels in newly created order snapshots: `en` (default when unset) or
`pl`. Any other value fails on startup. The supplied `.env.example` enables Polish.
Restart the backend after changing this setting. Currency remains USD. Product names,
descriptions, color/plate names and customer content are never translated; existing
orders retain their original snapshots. No migration or reseeding is required.
Tests explicitly select English regardless of application configuration, and localization
tests exercise both languages.

## HTTP API

All endpoints are under `/api`. Errors are JSON `{ "error": "...", "details": [] }`.
Admin requests use `Authorization: Bearer <ADMIN_TOKEN>`.

| Method | Path | Access / behavior |
|---|---|---|
| GET | `/health` | Public health check |
| GET | `/admin/session` | Admin key check, 204 on success |
| POST | `/admin/login` | Admin key login (1 KB JSON limit), sets an eight-hour HttpOnly session cookie |
| POST | `/admin/logout` | Admin revokes the current session cookie |
| GET | `/products` | Published products; authenticated admins receive all; up to 100 per page |
| GET | `/products/:id` | Public if published; admin otherwise |
| POST | `/products` | Admin creates a product |
| PUT | `/products/:id` | Admin replaces editable product fields |
| DELETE | `/products/:id` | Admin deletes a product |
| POST | `/orders/preview` | Non-mutating validation/pricing review; returns the required pricing digest |
| POST | `/orders` | Customer checkout; requires a reviewed pricing digest and revalidates current prices |
| POST | `/orders/track` | Guest lookup using order number and tracking token |
| POST | `/orders/track/reorder` | Guest retrieves configuration choices for reorder |
| GET | `/orders` | Admin list; optional `status` filter; `view=summary` omits configurations, textures and workflow records |
| GET | `/orders/:id` | Admin order details |
| GET | `/reports/orders` | Admin order counts, order values and top products |
| GET | `/reviews?productId=...` | Public approved reviews, newest 100 |
| POST | `/reviews/ratings` | Aggregate approved ratings for up to 100 published products |
| POST | `/reviews` | Submit a review using a delivered order and tracking code |
| GET | `/reviews/moderation` | Admin reviews, newest 500 |
| PATCH | `/reviews/:id` | Admin approves or rejects a review |
| POST | `/shared-configurations` | Create a seven-day configuration share link |
| GET | `/shared-configurations/:id` | Read an unexpired shared configuration |
| PATCH | `/orders/:id` | Admin changes status or internal note |
| DELETE | `/orders/:id` | Admin deletes an order |
| POST | `/model-files` | Admin binary STL/3MF upload, `X-File-Name` header |
| GET | `/model-files/:id` | Public model download |
| POST | `/media-files` | Admin binary PNG/JPEG/WebP/GIF upload (10 MB) |
| GET | `/media-files` | Admin media report with possible saved-product references |
| GET | `/media-files/:id` | Public description image download |
| DELETE | `/media-files/:id` | Admin deletes an image only if no saved-product reference is detected |

The backend also serves its own bundled demo models at `/models/*`. Neither storefront
nor administrator HTML is served by this process. Configure `CORS_ORIGINS` for both
independently hosted frontends; authorization/content-type/file-name preflights are
supported. Unconfigured browser origins receive 403.
Pagination totals and request IDs are exposed through CORS response headers.
Authenticated responses are private and uncacheable; product reads vary by authorization
and cookie. Per-process, per-IP, one-minute quotas permit ten login attempts, ten share
creations, 300 share reads and 300 other API requests across all paths. Case and trailing
slash variants share quotas. CORS preflights do not consume these quotas. Ten wrong administrator keys per
minute, at login or as `Bearer` on any route, block further key checks from that IP with 429
(even correct ones, unless a live session cookie accompanies them). The in-memory
limiter is bounded and is not a substitute for infrastructure-wide production limits;
set `TRUST_PROXY=1` only behind exactly one trusted reverse proxy.

Product lists accept `limit`, `cursor` (the last product ID from the previous page),
`search`, `category`, `minPrice`, `maxPrice`, `engraving`, `texture`, and `sort`
(`name`, `price-asc`, or `price-desc`). Keep filters and sort unchanged across pages.
`X-Total-Count` is the count before pagination. A missing or no-longer-matching cursor
returns 400; restart pagination if the catalog changes.
Limits must be positive integers (values above the endpoint maximum are capped); malformed
or repeated known filters return 400. Price bounds must be nonnegative and ordered.
Admin order lists likewise accept `limit` (up to 500), `cursor` (last order ID),
`status`, and `search`; `X-Total-Count` excludes pagination. Cursors must match the
current filters, and orders are sorted by creation time descending, then ID.
The current frontend clients traverse pages and keep the resulting lists in memory;
the screens do not yet provide incremental, server-paged navigation.

Checkout returns a random `trackingToken` once, together with the order number. Only its
SHA-256 hash is stored; it is excluded from administrative responses. Customers can POST
`{ "number": "...", "token": "..." }` to `/orders/track` for a limited order summary.
The token is not sent by email: customers must save it from the confirmation screen.
Older orders do not have a token and cannot use guest tracking. Neither the order number
nor token should be placed in URLs or access logs.
Administrators can add or clear an HTTPS shipment tracking URL on an order. Customers
with its tracking code can see that URL; it is not sent by email.
The reorder endpoint returns the original choices, including any uploaded texture data,
only after token verification. The storefront requires all items and options to remain
available, recalculates current prices, and asks the customer to review the cart; checkout
always validates and prices again on the server.

`POST /orders` accepts an optional `checkoutKey`: 32 random bytes as base64url (43 characters),
generated per checkout and repeated on every retry. A repeated key returns the order it
already placed with the same tracking token, instead of a second order; `changesIgnored: true`
marks a retry whose details differed. The token is derived from the key and only hashes are
stored, so treat the key as a secret. Without a key every request places a new order.

`POST /orders/preview` (implemented by `previewOrder(db, input)`) returns the authoritative
`PricingPreview`: normalized/repaired
line choices, prices, total, currency and a SHA-256 digest covering those items and the
revisions of ordered/referenced products. Checkout passes that digest as `pricingDigest`.
Every HTTP order creation requires this digest; an absent digest returns `409` with a
request to review current prices. Preview itself never creates orders or asset copies.
The order creator rechecks the digest under `withCatalogMutation` before asset capture or
insertion; a changed digest returns `409` and creates no order or asset copies. Invalid
template selections and measured engraving/component constraints are rejected before
normalization rather than silently repaired. Batch identifiers survive pricing and
verified reorder responses. The optional order-creation review callback remains inside
the same lock, before pinning, for additional checkout agreement checks.

### Revision-controlled production and quality workflow

All order edits send `revision`, taken from `order.workflow.revision` (legacy orders use
`0`). A single MongoDB compare-and-swap updates the fields, increments that revision and
appends status history atomically. Stale edits return `409`; reload and review rather
than automatically replaying. Normal transitions are pending → paid → printing →
shipped → delivered, with cancellation available before shipment. An otherwise invalid
transition requires `correction: true` and a nonempty `note`. Correction does not bypass
proof or inspection gates. Manual `paid` does **not** change the untracked payment
placeholder. Legacy orders retain their status and explicitly report unavailable earlier
history; their first edit starts history at their existing state.
The request schema also accepts `expectedRevision` and correction `reason` aliases,
normalizing them to `revision`/`note`. Missing or conflicting revisions and empty edits
are rejected. The workflow route uses this same exported `orderUpdate` schema.

`POST /orders/:id/workflow` is administrator-only and accepts `revision` plus:

- `action: "policy"`, `proofRequired`, `inspectionRequired`, `checklist` (1–30 short
  labels), `defectWindowDays` (1–365). Configure this per-order shop policy before
  production; defaults are optional review/inspection and a 30-day defect window.
- `action: "proof"`, `description`, optional `image` (PNG/JPEG/WebP base64 data URL).
  Each publication creates an immutable version, enables the review gate and clears
  approval for the new version. Prepare before printing, or after delivery for a
  remake's arrangement correction. Prior versions and decisions remain private.
- `action: "inspection"`, zero-based `line`, one-based `unit`, `checks` containing the
  complete current checklist in order (`{label, passed}`), `outcome: "pass" | "fail"`,
  optional private `evidence` text. Passing requires every check to pass. The latest
  decision per unit controls fulfillment; any failed unit blocks shipment/delivery,
  even when mandatory inspection is disabled. With inspection enabled, all units
  need passing decisions.
- `action: "remake"`, `defectId` or `inspectionId` (failed decision), `reason`,
  `specification: "original" | "approved-correction"` and, for corrections, an approved
  `proofVersion`. A separate job snapshots the affected unit and approval without
  overwriting original items, price or inspections. An arrangement proof cannot
  authorize new dimensions, materials or commercial terms. Stored remake items omit texture
  images (`textureDataUrl: null`); the remake package restores them from the ordered item.
- `action: "remake-status"`, `id`, `status`, `note`: pending/failed → printing →
  passed/failed; only a passed remake can become fulfilled. Every decision is retained.

Verified guests POST their `number` and `token` in the body to
`/orders/track/workflow`, with the current guest workflow `revision`:

- `action: "proof"`, exact `version`, `outcome: "approved" | "correction"`, optional
  `comment` (required for correction). Stale versions and repeated decisions return
  `409`. Printing requires approval of the exact latest version when enabled.
- `action: "defect"`, `line`, `unit`, `comment`, optional private image `evidence`.
  Delivery starts the configured policy window; late reports return `409`. Delivery
  corrections never reset that clock. Defects do not silently alter the original order.

Guest tracking exposes only the current proof/decision, revision, defect deadline and
the guest's defect descriptions—not internal inspection evidence, operator notes, older
proofs or remake jobs. Every proof, defect and package is accessed through authenticated
admin requests or token-verified POSTs, with no-store caching; no tracking credentials
appear in resource URLs. Images are MIME-checked against their actual bytes and stored in private GridFS rather
than accumulating inline image data in versioned order documents. Stale image uploads
are cleaned up when a revision conflict prevents publication. Images are limited to
8 MB encoded; the existing 10 MB request
limit still applies. The interfaces recommend files below 5 MB.

### Pinned manufacturing handoff

New orders snapshot the product revision, model/shape, parametric template, mesh metadata,
dimensions, plate choices and filament mapping. Model and prepared texture **bytes** are
copied into private `orderAssets` GridFS storage and hashed with SHA-256; checksums do
not trust catalog file-size metadata. Asset pinning runs inside `withCatalogMutation`,
serialized with catalog replacement and cleanup. Uploaded model originals referenced by
orders are also retained by cleanup. Bundled demo models are copied from a fixed local
allowlist. Other local paths and remote URLs are rejected clearly rather than fetching
untrusted addresses.
Snapshots also preserve rights-review metadata, the approved component interface and
any referenced component's revision/model/interface, independently of later catalog
changes. The specification checksum uses canonical JSON, so object insertion order is
not a new manufacturing specification.

Parametric organizer orders also pin server-generated binary STL bytes from the exact
template version and compartment selection. Their manifest sets
`geometryAtOrderedDimensions: true`: these meshes already use the ordered millimeters
and must not be rescaled a second time. Uploaded catalog meshes remain at their original
dimensions and require the manifest's ordered scaling.
Generated templates include their server-computed `preparedVolumeCm3` for the selected
compartment count and ordered scale.

`GET /orders/:id/package` downloads an administrator-only, self-contained JSON handoff
(`printforge-manufacturing-v1`) with machine-readable item snapshots, asset bytes as
base64, actual checksums and the proof approved for the latest production start before delivery.
Order lines using the same uploaded model share one pinned copy.
`GET /orders/:id/remakes/:remakeId/package` supplies the affected remake unit and its
explicitly approved arrangement correction, if any. The admin page downloads both.
The manifest flags manual decoration: text/layout/texture choices are not silently
baked into mesh geometry and this is not printer G-code. Packages omit customer/address
records, tracking credentials and internal operational evidence. Catalog replacement,
deletion or reset does not change pinned bytes. Legacy orders without snapshots return
`409` instead of pretending the current catalog is their agreed model. Explicit order
deletion also removes its private asset copies. Keep private database backups secure;
the in-process catalog lock is not a distributed lock across backend replicas.

The order report accepts inclusive `from` and `to` dates (`YYYY-MM-DD`, UTC). It counts
all orders, including cancellations, but excludes cancelled orders from order values
and top products. Values are grouped by currency; the shop currently uses USD.
These are order values, not verified payments or recognized revenue. Product names
are historical snapshots, so renamed products can appear separately.
The admin report screen can export the displayed aggregate report as CSV; it is not
an export of individual orders.

Reviews require a delivered order containing the product and its tracking token. One
review is permitted per order and product; it remains private until approved by an
administrator. Review text is stored as plain text and rendered as text. Orders created
before guest tracking cannot submit reviews. Customer photos are not yet supported,
and the moderation list is limited to the newest 500 entries.

New product ids never reuse one found in products, orders, reviews or active shared
configurations, so a deleted product's reviews cannot attach to another product.

Shared configuration links use 256-bit random tokens, expire after seven days, and are
deleted by MongoDB TTL cleanup. The API checks expiration even before TTL deletion.
Anyone holding the link can see all shared choices, text, and textures: do not use them
for sensitive information. Configuration payloads are limited to 3 MB. Links do not
include customer or order data. Protect application and proxy logs from recording URL
tokens, and use infrastructure-wide request limits in production.

## Rich product descriptions

`descriptionFormat: "html"` opts into sanitized HTML descriptions (maximum 100,000
characters). Without this field, `description` remains legacy plain text. Basic formatting,
links, images and videos are allowed; scripts, inline styles, event handlers and arbitrary
iframes are removed. Videos store URLs, not iframe markup. Frontends create allowlisted
YouTube/Vimeo embeds; direct MP4/WebM links use native video controls.

Optional `gallery` contains up to 50 `{ type: "image" | "video", url, alt }` entries shown
only in the carousel. Inline description media also appear in the carousel while remaining
in their original description positions. The frontends share some browser rendering helpers.

Image uploads use `application/octet-stream`, validate the file signature and store data
in the `mediaFiles` GridFS bucket. SVG and video uploads are rejected. Images are public,
not private attachments. Uploads persist immediately, including when product editing is
cancelled. They are retained when removed from descriptions or when products are deleted:
duplicated products and other descriptions may reference the same image. Back up this
bucket and account for retained/orphaned uploads when managing storage.
The administrator media library reports whether an upload ID appears in saved product
descriptions, galleries, or image URLs. This is advisory, not proof that a file is safe
to delete: unsaved drafts, external sites, encoded references, or other systems may use
it. The library does not offer cleanup, and the report loads all media and products.
Direct API deletion uses the same conservative upload-ID reference check and returns
409 for referenced images or 404 for missing images. It cannot detect unsaved or external
references, so administrators must verify those before explicitly deleting an upload.

## Manufacturing and pricing

One product may include multiple selected 3MF plates. Quantities count complete sets.
Volume is summed; base dimensions use the maximum extent on each axis and one scale
applies to all plates. The price includes the fixed fee and scaled solid volume. Premium
filament surcharges apply once per filament across the set; engraving, colored engraving
and picture texture fees each apply once per set.

Checkout normalizes current color/font/plate choices, validates dimensions and text,
and snapshots each plate's appearance plus administrator-owned text/texture layout.
Product color IDs and plate IDs must be unique. Mesh part keys must be unique within
the root part list and each plate; separate plates may intentionally share part keys.
If a selected plate has measured model metadata, its dimensions must be positive and
at most 270 mm, and its positive solid volume must not exceed its bounding box.
Thin plates below 5 mm and legacy plates without measurements remain supported;
unselected plate measurements are not subject to this manufacturing check.
Negative color deltas remain supported as discounts, but a product cannot be saved
if any attainable configuration has a negative price. Checkout independently rejects
negative or unrepresentable totals from legacy catalog data.
Customer-supplied placement and prices are never authoritative. The API accepts texture
PNG/JPEG/WebP data URLs up to 3,000,000 characters each, with a 10 MB JSON request limit.
Checkout and sharing check canonical base64 and detected MIME signatures, not just the
declared data-URL type. This is format detection, not a full image decoder.
Model uploads are limited to 50 MB. GridFS files are released only when no product refers
to them, so duplicated products can reuse an upload.
Upload-ID reference checks are case-insensitive, matching the download endpoints.
Catalog mutations and destructive upload cleanup are serialized within the documented
single backend process. Saves reject missing uploaded models and local description
images, including stale drafts whose uploads were deleted. External media URLs remain
external references and cannot be verified by this server.
This coordination is process-local, not a distributed MongoDB transaction: multiple
backend writer processes or direct database writes require deployment-wide coordination
before enabling destructive cleanup.

## Payment placeholder

Checkout does not collect or track payment. New orders contain a separate `payment`
snapshot with `status: "not_tracked"`, a null provider, and the server-calculated USD
amount in cents. Old orders may not have this field. The existing order status, including
the legacy `paid` value, does not update or verify the payment snapshot.

`src/payments.ts` defines a provider-neutral adapter boundary for creating payments,
verifying webhooks against their raw payload, and requesting refunds. No adapter, payment
endpoint, webhook, or refund processing is enabled. Before enabling a provider, implement
durable idempotency and event deduplication, authenticated webhook verification, state and
refund history, reconciliation, authorization, and currency-specific minor-unit handling.
The placeholder intentionally rejects currencies other than USD instead of assuming all
currencies have two decimal places.

Before production, use HTTPS, a strong admin key, request/rate limits and backups.
Keep uploads and customer details private where appropriate; add a payment provider if
needed (checkout currently records an order without collecting online payment).
