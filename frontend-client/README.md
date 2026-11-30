# PrintForge customer storefront

React/TypeScript/Vite application. No admin screens, authentication state or
administrative API operations are included. Shared domain and browser source lives in
`../shared/`; localization, application-specific rules and tests remain local.

```bash
npm ci
cp .env.example .env
npm run dev
```

Node 22+ is required. Development runs on port **5173**. `npm test` runs this application's
tests; `npm run build` type-checks and produces `dist/`; `npm run preview` uses port 4173.
The backend must be running for API access. Keep `../shared/` available to build or test;
no backend source is required.

## Configuration and deployment

- `VITE_API_URL`: public API base URL including `/api`; default `/api`.
- `API_PROXY_TARGET`: development/preview proxy target, default `http://localhost:3001`.
- `VITE_APP_LANGUAGE`: static interface language, `pl` (Polish) or `en` (English).
  The supplied `.env` and example select Polish; an unset value selects English.
  Customers can switch languages in the header; the browser saves their choice and
  reloads the page after confirmation. A saved preference overrides this setting.
  Unknown or empty values fail explicitly. Restart development or rebuild after changes.
  This setting also controls document language/title, number formatting and plural forms.
  Currency remains USD; product names, descriptions, color names and customer content
  are not machine-translated or rewritten.

Translations belong to this application only: `src/i18n/pl.json` maps typed English
source messages to Polish. UI and validation use `t()` from `src/i18n`; interpolated
values stay separate from translated text. Count messages use locale-aware plural rules.
Add every new static message and preserve its named placeholders; adding another language
requires its catalog and an explicit entry in the language resolver. Tests pin English
independently of `.env`, with dedicated Polish catalog/UI regressions.

For separate hosting, set `VITE_API_URL=https://api.example.com/api` before building,
configure the backend to allow the shop origin, and host `dist/` with SPA fallback.
For a same-origin reverse proxy, route `/api` and `/models` to the backend. Bundled and
uploaded model/image paths resolve to the API host; absolute URLs and image data URLs
remain unchanged. Never configure an admin secret in this application.

## Customer features

- `/`: catalog with actual STL/3MF thumbnails. Product photos take precedence.
  Thumbnails are lazy-loaded, cached and generated with one short-lived off-screen renderer.
- `/compare`: compare up to three published products at a common width or an exact
  requested size. Every model retains its proportions; incompatible sizes have no quote.
- `/product/:id`: live model previews, proportional size controls (5–270 mm per side),
  filament selection and painted-part replacements, text/font/text color and image relief.
  On desktop, the description and media carousel occupy the left column; every preview,
  appearance/size control and order action occupies the right. Mobile stacks description
  before configuration. The product photo, carousel-only gallery and inline images/videos
  appear in a deduplicated carousel above the description; inline media also retain their
  original positions. Videos use controls without autoplay (YouTube, Vimeo or MP4/WebM).
  The customer carousel uses left/right overlay arrows with full-height edge hit areas
  and a small overlaid slide count, not a media list below. Slides animate in the selected
  direction; arrows fade on hover/keyboard focus and remain visible on touch devices.
  Reduced-motion preferences shorten slide animations and disable arrow fades. Video
  players stay between the navigation areas so their native controls remain usable;
  leaving a video unmounts it immediately instead of keeping hidden playback running.
- `/cart`: persistent cart and checkout. The backend recalculates the current prices.
  Review server-validated line prices before final confirmation; price or product
  revision changes require a fresh review and never silently place a different order.
  There is no online payment; successful checkout records an order for shop follow-up.
  Customer fields are locked while submission is pending and remain available for
  correction after a failure. Stored cart quantities and texture data are validated
  against the same supported limits as new configurations. Optional appearance and
  plate snapshots are checked before rendering; displayed plates require matching
  customization choices. Older carts without optional snapshots remain supported.
- `/track-order`: look up a new guest order using its number and the tracking code shown
  once at checkout. Save both; codes cannot be recovered or emailed by this application.
  Reorders use current prices and require every saved option to remain available.
- `/favorites`: locally saved favorite products. Unavailable products remain listed until
  removed. Favorites are stored in this browser only and do not sync across devices.

Shop-configured product metadata can enable measured engraving fit guidance, a
server-owned compartment organizer template, evidence-backed material advice,
replacement-component interface checks and public design attribution. Guidance does
not guarantee safety-critical suitability or legal validity. Compatible secure-context
WebXR devices can place single-model STL/organizer exports at true scale; unsupported
devices and multi-plate/3MF products keep the dimensioned preview. AR omits lettering,
textures and filament colors, and never publishes private personalization.
- Product pages can save up to 20 named configurations per product in the browser,
  including quantity and textures; configurations can be duplicated and restoring
  repairs obsolete product options.
- Product configuration links expire after seven days. Anyone with the link can view
  customization text and images. Restore is explicit and applies current product options.
- Product pages show approved reviews and accept reviews from customers with a delivered
  order and tracking code. Reviews are subject to administrator moderation.

Browser drafts use `printforge.productDraft:<id>` in localStorage. Dimensions/shared
scale, quantity and every plate's colors, lettering and uploaded texture survive
navigation and reload, even after adding to the cart. Current product metadata repairs
obsolete choices. Invalid text or unfinished dimensions stay editable and block ordering.
Storage failures show a warning. Cart storage remains `printforge.cart`. Drafts and cart
are local to the browser origin, so retain the previous shop origin when deploying this
separation if customers should retain their existing browser state.

Rich descriptions use `descriptionFormat: "html"` and are sanitized before rendering.
Older descriptions remain escaped plain text, including literal angle brackets. The
storefront never trusts arbitrary iframe HTML: recognized video URLs create allowlisted
embeds. Description image paths resolve to the configured API origin for separate hosting.

## 3MF and multi-plate sets

3MF archives have a 256 MiB combined declared uncompressed-size budget across all
entries. Oversized archives are rejected before unpacking, independently of the
compressed model-file limit.

Standard 3MF materials and Bambu Studio/OrcaSlicer filament palettes, extruder assignments
and painted-triangle subdivision are supported. Up to eight editable colors are offered;
malformed painting produces a visible error. PrusaSlicer-specific palettes and multiple
beds are not supported.

Each administrator-selected plate has its own preview and appearance controls. Dimensions
and proportional scale cover the whole set. The base price/fixed fee are for the set;
premium filament is charged once per filament, and engraving/colored engraving/texture
fees once per set. Cart details retain each plate's appearance.

Catalog starting prices account for attainable filament-discount combinations
across parts and plates. Discounts are supported, but product validation requires
every attainable configuration total to remain nonnegative.

Administrator-owned text anchors/alignment and texture centers/sizes apply automatically
to these previews. Missing layout settings keep legacy centered text and repeated texture.
Caps are undecorated. Customers cannot override the stored placement through checkout.

The local `fixtures/models/` directory is used only by tests and is not the runtime model
source. Production model assets belong to the backend.

## Configuration review, editing and personalization (I01–I04, I06, N05)

- Draft, named/shared restores, catalog refreshes and cart edits report replaced
  colors/fonts, removed part choices/plates and disabled decorations. Each affected
  plate and old/new value is listed; adding requires acknowledgement. Pending repairs
  survive reloads and further edits. The current price and difference from a stored
  draft/cart price appear when available; legacy/named/shared snapshots without a
  price explicitly show that the previous price is unknown. Cleared dimensions stay
  editable and block adding until valid.
- **Edit configuration** opens an isolated cart configurator. Update replaces only
  that line, retaining ID, timestamp, batch ID and quantity (unless deliberately changed).
  Cancel/navigation never modifies the independent product draft or cart.
- Undo/redo is session-only and scoped to the mounted product/editing session.
  Consecutive text/size edits within 700 ms group together; texture replacements and
  multi-plate operations are atomic. New edits clear redo. History retains at most
  30 steps and 12 million image-data characters per stack.
- **Apply selected fields to other plates** independently copies filament, lettering
  (text/font/color), and/or texture. Unsupported source part keys are shown before
  applying and skipped. Target-only choices, size and designer-owned layout are preserved.
  Template selections and paired-component fit references also survive normalization,
  plate copying, saved/browser drafts and batch personalization; unfinished numeric
  selections remain editable. Advanced option validation gates adding and sharing.
- Texture preparation retains the existing PNG/JPEG/WebP MIME, upload-size and resize
  limits. Percentage crop, quarter-turn rotation, brightness, contrast and grayscale
  inversion have a preview. Apply stores that exact preview in the configuration/cart
  snapshot. Cancel preserves the previous texture; reset restores the exact default
  resized/white-flattened upload. Late uploads/preparations cannot overwrite cancellation,
  removal or newer selections. Product photograph processing is unchanged.
- **Batch personalization** accepts UTF-8 CSV with `text` or `text,colorId` headers,
  quoted fields/escaped quotes and optional approved filament IDs. Limits: 64 KiB,
  50 rows, and the existing 50 total order lines. Every row is previewed, dimension/
  lettering/color validated and individually priced; any invalid row blocks the batch.
  Each accepted row creates an independent quantity-one configuration on every included
  plate. Lines share a `batchId` retained through editing/checkout for manufacturing
  traceability. Discounts and quantity limits are unchanged.

Focused tests: `ProductPage.test.tsx`, `configurationState.test.tsx`,
`customizationFeatures.test.ts`, and `TextureUpload.test.tsx`.
