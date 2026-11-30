# PrintForge administration

React/TypeScript/Vite application for products and orders. No customer cart, checkout
or customer draft storage is included. Common domain and browser code lives in
`../shared/`, which must be present when building or testing; localization and
application-specific rules remain local.

```bash
npm ci
cp .env.example .env
npm run dev
```

Requires Node 22+. Development runs on port **5174**, redirecting `/` to `/admin`.
Sign in using the backend's admin key; it is held in sessionStorage for this browser tab.
If browser storage is blocked, the key remains in memory until reload. Signing out
clears loaded products; late responses from the previous session are ignored.
`npm test` runs local tests. `npm run build` produces `dist/`; `npm run preview` uses 4174.

## Configuration and deployment

- `VITE_API_URL`: public API base URL including `/api`; default `/api`.
- `API_PROXY_TARGET`: development/preview proxy target, default `http://localhost:3001`.
- `VITE_STOREFRONT_URL`: external shop link, default `http://localhost:5173`.
- `VITE_APP_LANGUAGE`: static administrator UI language, `en` or `pl`. Unset defaults
  to `en`; any other value (including an empty value) fails explicitly. The local
  `.env` and `.env.example` select `pl`. Restart Vite after changing it, or rebuild
  for production; there is no runtime language switch.

To host separately, build with `VITE_API_URL=https://api.example.com/api`, allow the admin
origin in backend `CORS_ORIGINS`, and serve `dist/` with SPA fallback. Relative API/model
paths resolve to the backend origin; persisted product URLs remain unchanged. Never put
the backend secret in a `VITE_*` variable. The admin key is entered at sign-in, not built
into JavaScript.

### Localization boundary

All dictionaries, typed translation/interpolation helpers and locale formatting live
in this app's `src/i18n/`. English message keys are the English dictionary; `pl.ts`
contains the matching Polish translations. Translate static strings at their source
(including validation, rich-editor controls, previews and accessibility labels), never
by scanning or rewriting rendered DOM or stored rich HTML. Vite also emits the selected
document language and page title. Shared browser code uses this application's translation
helper through the `@app` alias.

Dates, dimensions, volumes, counts and prices use `en-US` or `pl-PL`; the existing
**USD currency is unchanged**. Number-input values, JSON field names, status/shape IDs,
font names and storage keys keep their original contracts. Product names/descriptions,
filament and plate names, media alternative text, customer content, internal notes and
historical order/price snapshots remain exactly as stored. API-provided error messages
and details are server content and are retained; administrator-generated errors are
localized. Localization never migrates or rewrites persisted data.

The Vitest configuration explicitly selects English independently of deployment `.env`.
`src/i18n/i18n.test.ts` and `src/i18n/UI.test.tsx` additionally exercise both languages,
Polish plural forms, validation/formatting, sign-in, product/editor/preview/order UI and
unchanged save payloads/HTML. Run `npm test` and `npm run build` after adding translations.

## Products and previews

Product list: search, real model thumbnails, publish toggle, duplication and deletion.
Product mutations are serialized across rows so overlapping actions cannot unlock
an unfinished mutation. Order fulfilment fields are locked during an update.
Negative filament price adjustments remain supported as discounts, but every
attainable configuration total must remain nonnegative, including combinations
of distinct discounted filaments across parts/plates and colored engraving.
Editor: metadata/photo, original dimensions and solid volume, base price/fixed fee,
filament options, engraving limits/fonts/text colors and picture-texture fee. STL/3MF
uploads populate model measurements. Selected Bambu/Orca plates are sold as one set,
with separate appearances and one customer scale. Switching selected plates preserves
their layout; replacing the model clears old plate layouts.

3MF archives have a 256 MiB combined declared uncompressed-size budget across all
entries. Oversized archives are rejected before unpacking, independently of the
compressed model-file limit.

**Save product** saves without leaving the editor and shows a confirmation. For a new
product, it opens that product's edit URL so later saves update it instead of creating
duplicates. **Save and exit** saves and returns to the product list. Both actions validate
first and stay in the editor on failure. Editing is locked while saving; already-uploaded
model files are reused when retrying metadata or saving again. Saving is also blocked
while a product photo is being processed or a model/plate analysis is running.

### Unsaved recovery and conflicting edits (I07/I08)

The editor warns before closing/reloading a dirty tab or navigating away. Confirming
navigation discards that product's recovery copy; **Discard unsaved changes** explicitly
resets the editor. Opt into **Keep a recovery draft in this browser tab** to persist text,
pricing and structured metadata in sessionStorage. Recovery is versioned, product-specific,
expires after seven days, and retains the editor's base revision. It is separate from
publishing: reopening offers **Restore recovery draft**, never an automatic save.
Pending STL/3MF object URLs/files cannot survive reload: recovered drafts name the missing
file and require reselection or deliberate removal before saving. Storage/quota/corruption
errors leave in-memory edits intact. Successful save, explicit discard and sign-out clear
recovery drafts; disabling recovery also removes the stored copy.

Updates carry the editor's base revision (legacy products default to 1). A 409 retains the
local draft, retrieves the latest server product and displays base/local/server field
differences, including descriptions, models and metadata. **Reload server version** discards
local edits only after confirmation. **Reapply local draft** deliberately adopts the displayed
server revision while retaining the entire local draft; it does not merge or publish anything.
Save explicitly afterward. Another intervening edit can still conflict and requires a fresh
decision; ordinary context refreshes never silently advance the draft's base revision.

### Reviewed product metadata (I05/N02/N06/N09/N10)

The editor supports measured product/per-plate engraving regions and minimum lettering
size with evidence and optional blocking; server-owned, versioned organizer templates with
bounded compartments/wall thickness (no uploaded mesh); reviewed material evidence, limits,
temperature, outdoor use and finishes; separately priced component families, interface
versions, compatible roles and validated scale ranges; and designer/source/license/version,
public attribution and commercial-authorization review. Optional records are enabled
deliberately and existing products remain compatible when absent. Removing a record is an
unsaved change until Save. Replacing the model or editing rights fields resets the review
attestation, requiring deliberate review of the updated record. Backend validation is
authoritative: preview/fit/material guidance
is not a physical safety guarantee, and rights review is an administrator attestation.
For organizer templates the base-volume field is read-only and derived at the minimum
compartment count; example pricing uses that derived volume. The backend recalculates it
authoritatively instead of trusting a stale slicer volume.

Focused validation: `npm test -- src/pages/admin/ProductEditorPage.test.tsx
src/utils/productRecovery.test.ts src/api/productRevision.test.ts
src/store/ProductsContext.test.tsx`.

The description has a WYSIWYG editor with headings, emphasis, lists, quotes and links.
Add images by HTTP(S) link or select multiple PNG/JPEG/WebP/GIF files (maximum 10 MB
per image). Every selected image is uploaded sequentially and retained; selecting an
existing media node does not replace it when adding another. Batch failures identify
the affected filenames, keep successful images and continue with the remaining files,
including when another selected file fails local type/size validation.
Videos are links only: YouTube, Vimeo and direct MP4/WebM. Choose **Description and
carousel** to insert at the current editing position and also include it in the top
carousel, or **Carousel only** to leave the body unchanged. Alternative text labels
images and titles videos. The original product photo is also shown in the carousel.

**Product media** lists the product photo, every inline image/video occurrence and every
carousel-only entry, with image thumbnails or video links and placement labels. Edit URLs
and alternative text using **Update media**; apply or cancel these edits before saving
the product. Move media between description/carousel-only placement, select an occurrence
in the description, reorder carousel-only entries, or remove individual occurrences.
Surrounding description text is preserved. The product photo links to its existing editor
and can be removed from the list. This is a per-product manager, not a shared media library;
the storefront carousel continues to deduplicate repeated type/URL pairs.

Uploaded images are stored immediately; cancelling, removing media or deleting a product
does not delete them, since other/duplicated products may reuse their URLs. Saving is
disabled throughout the upload batch and while media-row edits are unapplied. Upload
errors are displayed. Videos cannot be uploaded.
Legacy descriptions stay plain text until edited; edited descriptions use sanitized HTML.
The local preview uses the same description-left/configuration-right layout as the shop.
Videos inside the description have a dedicated **Drag to move video** handle above the
player, plus **Move video up/down** buttons for precise or keyboard-accessible positioning.
These change the video's position among description blocks without removing surrounding
text. Editor controls are not stored in the description; only the video markup is saved.

Text placement is inside **Engraving**; texture placement/size is inside **Picture
texture**. Plate selectors in these sections stay synchronized with the live preview.
Text uses X/Y anchors and left/center/right plus top/middle/bottom alignment. Texture
uses a center and width/height (1–100%). **Scale both axes together** starts enabled:
either size slider changes both percentages; enabling it again matches height to width.
Existing saved dimensions are not rewritten simply by opening the editor.

Coordinates describe the unwrapped model: X 50% faces front, X 0/100% meets at the back,
Y 0% is bottom and Y 100% top. Content wraps horizontally and clips vertically; caps are
undecorated. Generic boxes retain per-face mapping. Missing layouts preserve centered
text and repeating texture; reset buttons restore those defaults. Sample text/checker
patterns are preview-only, not customer content.

Product preview links open `/product/:id` **inside this admin application**, behind
admin sign-in, including unpublished products. The local preview offers per-plate
appearance and shared scale controls without customer cart or order submission.

## Orders

Order list: status filtering, text search, totals. Details: customer/shipping information,
per-plate filament/text/texture choices and placement snapshots, uploaded texture images,
price breakdown, status changes and internal notes. The backend validates permissions
and recalculates prices independently; frontend state is never authoritative.

3MF rendering supports standard colors and Bambu/Orca palettes, extruder assignments
and painted triangles. PrusaSlicer-specific palettes and multiple beds are not supported.
Test models in `fixtures/models/` are private fixtures, not shared runtime assets.
