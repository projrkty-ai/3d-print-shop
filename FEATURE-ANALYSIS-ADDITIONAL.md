# PrintForge: additional functionality improvements and new features

Analysis date: 2026-11-28.

This document proposes **10 improvements to existing functionality** and **10 new
features**, based on the current repository. These are recommendations, not implemented
changes in the original analysis. Implementation notes below describe the delivered
MVP scope. The existing [FEATURE-ANALYSIS.md](./FEATURE-ANALYSIS.md) is unchanged.

## Implementation notes

The proposals below remain the acceptance specification. Implementations are
deliberately bounded rather than substitutes for workshop validation:

- Customer workflows include repair review, isolated cart-line editing, bounded
  undo/redo, selective plate copying, prepared textures and bounded CSV batches.
- Administrator editing uses opt-in tab recovery and revision-aware conflict handling.
- Checkout reviews authoritative prices before final submission.
- Fulfillment has explicit revision-checked transitions and timestamped history.
  Guest-verified, versioned proofs can gate printing, and replacing a proof requires
  fresh approval. Payment tracking remains separate from operational status.
- Administrator-only manufacturing packages pin asset bytes/checksums and product,
  template, material, component and rights metadata. Packages omit customer contact
  details and tracking credentials. Legacy orders without pins are identified as
  unreproducible rather than reconstructed from the current catalog.
- Quality checklists record per-unit outcomes. Failed required inspections block
  shipment; verified defect reports use a configured delivery window, and linked
  remake jobs preserve the original order and approved specification.
- Product comparison preserves proportions and refuses incompatible exact sizes.
- Engraving guidance uses shop-entered measurements and evidence; it is an approximate
  lettering estimate, not a font-specific manufacturing guarantee.
- The first parametric template is a server-generated organizer with 1-20 bounded
  compartments and a minimum scaled wall thickness of 0.8 mm. Changes to geometry
  require a new template version. Uploaded arbitrary meshes are not templates.
- True-scale AR uses WebXR surface hit testing in a secure context on compatible
  devices. The first export supports single-model shop-hosted STL and organizer
  geometry. Multi-plate/3MF and unsupported devices retain the ordinary dimensioned
  preview; AR never exports private lettering or textures. No mesh is stretched to
  compensate for incorrect measurements.
- Material advice uses reviewed profiles, exposes evidence/limitations, and sends
  unknown or safety-critical requirements to workshop review.
- Replacement components are distinct catalog products with reciprocal, versioned
  interface constraints and their own prices; matching dimensions alone imply no fit
  guarantee.
- Rights review is explicitly a shop attestation. Public attribution and historical
  manufacturing rights records do not imply automated legal validation.

All I01-I10 and N01-N10 have MVP implementations with regression coverage. Product
and checkout reference serialization uses the supported single-process backend;
MongoDB compare-and-set independently rejects stale product/order writes. AR surface
placement requires compatible hardware and has not been hardware-tested in this
development environment.

## Scope and non-overlap

The original analysis already recommends catalog search/filtering, API pagination,
administrator user authentication, production API hardening, address/delivery validation,
orphan-media management, 3D performance optimization, end-to-end/accessibility testing,
runtime languages/currencies, and shared-package/CI restructuring.

Its new-feature list covers online payments, accounts/order tracking/reordering/invoices,
shipping/tax, notifications, customer model uploads/quotes, inventory/capacity,
coupons/promotions, favorites/saved configurations/sharing, reviews/customer galleries,
and business dashboards/reporting. **None of those is proposed again here.**

Some recommendations below extend the same screens, but introduce different behavior.
For example, editing an existing cart line is not order-history reordering; transient
undo is not another saved-configuration system; an order proof is not approval of a
customer-uploaded model; and a manufacturing package is not an invoice or report export.

### Current implementation baseline

- The storefront already has catalog filters, local favorites and named configurations,
  expiring share links, moderated reviews, guest tracking and reorder.
- The configurator supports proportional sizing, per-plate appearances, engraving,
  textures, live previews and browser-persisted drafts.
- Checkout reprices on the backend, but explains changed totals after the order is placed.
  Online payment is still unavailable.
- Administration supports model analysis, rich descriptions, product editing, order
  status/notes/tracking URLs, aggregate reports and an unused-image management screen.
- Shared domain code owns pricing, normalization and validation. Shared browser code
  owns image preparation, surface painting and model preview behavior.

Evidence: [storefront README](./frontend-client/README.md),
[administrator README](./frontend-admin/README.md),
[backend README](./backend/README.md), and the source references under each proposal.

### Priority and effort

**High** addresses a frequent workflow or costly mistake; **Medium** improves an
established workflow or introduces useful differentiation. **Small / Medium / Large**
are relative implementation sizes, including schema compatibility and validation,
not delivery-time commitments.

## 10 improvements to current functionality

### I01. Explain repaired customer choices instead of silently substituting them

**Priority: High | Effort: Medium**

**Current behavior:** [draft restoration](./frontend-client/src/store/useProductDraft.ts)
and [customization normalization](./shared/domain/utils/customization.ts) repair
removed colors, fonts, parts and plates. They do not return a structured explanation
of what changed.

**Proposal:** Return a normalization result containing the repaired customization and
field-level changes. Display a review panel identifying affected plates, old choices,
replacement choices and any resulting price difference. Require acknowledgement of
material changes before adding the repaired configuration to the cart.

**MVP acceptance:** Removing a selected color produces one explicit change entry;
unaffected plates remain unchanged; an unfinished dimension remains editable rather
than being silently corrected. Normalization without changes needs no acknowledgement.

**Boundary:** Improve restoration transparency; do not add another save/share system.

### I02. Edit an existing cart item's configuration in place

**Priority: High | Effort: Medium**

**Current behavior:** [CartPage](./frontend-client/src/pages/CartPage.tsx) changes quantity
or removes items. Its product link opens the product page, where the action adds a new
line instead of replacing the selected line.

**Proposal:** Add an explicit "Edit configuration" action that loads the cart item's
choices into an isolated configurator. "Update cart item" replaces that line only,
revalidates current product options, refreshes its readable snapshot and recalculates
its price. Cancel leaves both the cart and the independent product draft unchanged.

**MVP acceptance:** Editing one of two lines for the same product updates only that
line, preserves its identity and quantity unless deliberately changed, and cannot
accidentally create a duplicate line.

**Boundary:** This is pre-checkout cart editing, not historical-order reordering.

### I03. Add transient undo/redo to customer configuration

**Priority: Medium | Effort: Medium**

**Current behavior:** [ProductPage](./frontend-client/src/pages/ProductPage.tsx) updates
the current draft directly; it has no configuration-change history.

**Proposal:** Maintain a bounded, per-product undo stack for size, color, lettering and
texture edits. Group consecutive text keystrokes or slider movements into useful undo
steps. Treat a texture replacement as one step, and make a new edit clear the redo stack.

**MVP acceptance:** A user can undo a multi-plate appearance change and redo it without
losing unrelated fields. Switching products never applies another product's history.
Limit retained image history so undo does not exhaust browser memory.

**Boundary:** Session editing history only; named configurations and share links stay
as they are. This is not the original saved-configuration proposal.

### I04. Apply selected appearance fields across multiple plates

**Priority: Medium | Effort: Medium**

**Current behavior:** [per-plate panels](./frontend-client/src/pages/ProductPage.tsx)
and [SurfaceOptions](./shared/frontend/components/customization/SurfaceOptions.tsx)
require repeated edits when several included plates need the same appearance.

**Proposal:** Add "Apply selected fields to other plates" with a source plate, target
plates and field checkboxes. Support filament, lettering/font/color and texture
independently. Show incompatible part keys before applying rather than copying arbitrary
part maps. Never copy administrator-owned decoration placement through this action.

**MVP acceptance:** Copying lettering to two targets does not overwrite their textures,
dimensions or layout. Unsupported part mappings are reported. Price calculation still
uses complete sets and once-per-filament/once-per-set fees.

### I05. Show physical engraving fit and readability guidance

**Priority: High | Effort: Large**

**Current behavior:** [engraving validation](./shared/domain/utils/validation.ts)
checks characters, length and line count. [Surface painting](./shared/frontend/utils/surfacePainting.ts)
shrinks rendered text to a visual canvas region, which is not a physical printability
assessment.

**Proposal:** Let administrators define a measured engravable region and a
shop-validated minimum lettering size per product/plate. Estimate lettering size at
the selected print scale, highlight clipping and explain when text would become too
small. Keep approximate preview guidance distinct from manufacturing approval.

**MVP acceptance:** The same text at two print scales receives different measured fit
results when appropriate. An out-of-region anchor is visible. A canvas preview alone
never labels text as guaranteed printable; authoritative blocking rules need validated
product metadata and matching backend checks.

**Boundary:** Improve personalization quality, not bundle size, parsing speed or test tooling.

### I06. Add texture preparation controls before accepting an uploaded image

**Priority: Medium | Effort: Medium**

**Current behavior:** [TextureUpload](./shared/frontend/components/customization/TextureUpload.tsx)
accepts an image, while [image preparation](./shared/frontend/utils/image.ts) resizes
it and flattens transparency. The customer cannot crop, rotate or tune relief contrast.

**Proposal:** Add a preparation dialog with crop, quarter-turn rotation, brightness,
contrast and grayscale inversion. Show the resulting relief preview before applying.
Use a texture-specific pipeline so processing does not change product photographs.
Store the accepted prepared image, optionally alongside versioned adjustment metadata.

**MVP acceptance:** Cancel preserves the previous texture; reset reproduces the default
preparation; cart and order snapshots contain the same accepted image shown in preview.
Existing MIME/size limits and asynchronous cancellation behavior remain enforced.

### I07. Recover unsaved administrator product edits

**Priority: High | Effort: Medium**

**Current behavior:** [ProductEditorPage](./frontend-admin/src/pages/admin/ProductEditorPage.tsx)
keeps a cloned product draft in component state. Saving is explicit; it has no persistent
recovery draft or unsaved-navigation confirmation.

**Proposal:** Warn before leaving a dirty editor and provide opt-in, tab-scoped draft
recovery. Include product identity, draft format version and base product revision.
Separate recovery storage from publishing. Clear it on confirmed save/discard or sign-out,
and show storage failures without losing in-memory edits.

**MVP acceptance:** A reload can recover text and pricing edits. Expired blob URLs are
never presented as recoverable files: either retain pending binary data in appropriate
browser storage with consent or explicitly ask the user to select the file again.
Restoring a draft never publishes it automatically.

**Boundary:** Administrator editing recovery, not customer saved configurations.

### I08. Detect conflicting administrator edits before overwriting a product

**Priority: High | Effort: Medium**

**Current behavior:** [product replacement](./backend/src/routes/products.ts) is
serialized against catalog cleanup within a process, but does not require the editor's
base revision. A later save from a stale tab can overwrite a newer edit.

**Proposal:** Add an integer product revision and require it on updates. Perform an
atomic compare-and-set, returning a conflict response when the revision changed.
Show base/local/server differences in the editor; initially support reload or explicitly
reapply local edits rather than silently merging rich HTML or model replacements.

**MVP acceptance:** Two tabs editing revision 7 cannot both replace it successfully.
The losing tab retains its draft and displays a conflict. Existing products receive a
compatible initial revision; unrelated-product saves do not conflict.

**Boundary:** Content concurrency control, not new administrator accounts or login auditing.

### I09. Make order status updates an explicit transition workflow

**Priority: High | Effort: Medium**

**Current behavior:** [AdminOrderPage](./frontend-admin/src/pages/admin/AdminOrderPage.tsx)
offers all statuses, while [the order update route](./backend/src/routes/orders.ts)
accepts a status replacement without recording transition history.

**Proposal:** Define allowed transitions and show their meaning before confirmation.
Append timestamped previous/new status and an optional operator note. Require an
explicit correction action for backwards transitions; reject stale concurrent updates.
Keep manual "paid" status distinct from the untracked payment placeholder.

**MVP acceptance:** Invalid transitions cannot bypass the UI through the API. A valid
update changes status and appends its event atomically. Historical orders retain their
existing status and show that earlier transition history is unavailable.

**Boundary:** Operational state correctness and per-order history; no payment integration,
customer notification service, capacity scheduling or business dashboard.

### I10. Review authoritative price changes before submitting the order

**Priority: High | Effort: Medium**

**Current behavior:** [checkout](./frontend-client/src/pages/CheckoutForm.tsx) submits
directly to order creation. [The confirmation](./frontend-client/src/pages/CartPage.tsx)
explains a changed total only after the backend has created the order.

**Proposal:** Add a non-mutating pricing/validation preview that shows line-by-line
differences from the cart snapshot before final confirmation. Bind final submission
to the reviewed revisions or pricing digest and revalidate it atomically; if it changed,
return a fresh preview for acknowledgement instead of placing a different-priced order.

**MVP acceptance:** A changed filament surcharge is visible before order creation.
Previewing creates no order. A second price change between preview and submission
requires another review; browser-provided prices never become authoritative.

**Boundary:** Price consent only, not shipping/tax calculation, address validation,
online payment or a customer model-quotation workflow.

## 10 new features

### N01. Side-by-side product comparison

**Priority: Medium | Effort: Medium**

**Evidence and opportunity:** [CatalogPage](./frontend-client/src/pages/CatalogPage.tsx)
already filters products, but [Product](./shared/domain/types.ts) data is displayed
one product at a time.

**MVP:** Compare up to three published products by original dimensions, supported size
range, material, included plates, personalization capabilities and price at a comparable
user-selected size. Explain when the requested dimensions cannot apply to every product.

**Acceptance:** Comparison never stretches a model to invent a valid match, never exposes
unpublished products and uses existing authoritative pricing rules.

**Boundary:** Decision support across selected products, not another catalog search/filter.

### N02. Shop-authored parametric product templates

**Priority: Medium | Effort: Large**

**Evidence and opportunity:** Current [customization](./shared/domain/types.ts) changes
scale and surface appearance, not geometry parameters.

**MVP:** Introduce approved templates such as an organizer with a selectable compartment
count or a nameplate with selectable corner radius. Store a template version and bounded
parameters. Generate geometry server-side or validate it against a server-owned template,
then calculate volume, price and manufacturing constraints from that generated model.

**Acceptance:** Unsupported parameter combinations are rejected. The order references
the exact template version/parameters; manufacturing does not depend on an untrusted
browser-generated mesh.

**Boundary:** Customization of shop designs, not customer STL/3MF upload or quote requests.

### N03. True-scale augmented-reality placement

**Priority: Medium | Effort: Large**

**Evidence and opportunity:** The existing [preview](./shared/frontend/components/ProductPreview.tsx)
normalizes and bounds display scale to fit the camera; it is not a real-world placement tool.

**MVP:** Offer a compatible-device AR view using validated, correctly scaled model
exports. Start with products without engraving/texture; clearly state any omitted
personalization. Preserve per-plate dimensions and offer an ordinary dimensioned view
when AR is unavailable.

**Acceptance:** A configured 100 mm item is exported at 0.1 m, not normalized preview
size. Multi-plate display spacing is not mistaken for manufacturing dimensions.
Do not publish private personalization just to generate an AR asset.

**Boundary:** A new viewing modality, not the original rendering-performance proposal.

### N04. Customer approval of a personalization proof

**Priority: High | Effort: Large**

**Evidence and opportunity:** [Orders](./shared/domain/types.ts) preserve choices, but
there is no customer approval record for the exact lettering/image arrangement.

**MVP:** Let an administrator create a versioned proof for an existing catalog order.
An authenticated guest session can approve it or request a correction with a comment.
Gate the relevant production transition on approval when proof review is enabled.
Use existing guest verification as a starting point, without putting tracking codes in URLs.

**Acceptance:** Approval identifies the exact proof version. Replacing a proof invalidates
its approval. Rejecting a proof does not silently mutate the original order or its price;
commercial changes require explicit agreement.

**Boundary:** Post-order personalization sign-off, not customer model-upload approval,
new accounts, or automated notifications.

### N05. Batch personalization for one catalog product

**Priority: High | Effort: Large**

**Evidence and opportunity:** An [order line](./shared/domain/types.ts) has one
customization and a quantity, so a quantity of 20 repeats the same personalization.

**MVP:** Import a bounded CSV containing one name/message per unit, optionally with
approved color IDs. Show a preview and validation result for every row. Convert accepted
rows into distinct configurations/order lines while retaining a batch identifier.
Keep current quantity and order-size limits until explicitly extended on both sides.

**Acceptance:** An invalid row is identified before submission; no unit receives a
neighboring row's lettering; each unit is priced by existing server rules and remains
traceable during manufacturing.

**Boundary:** CSV input for personalized production, not CSV reporting or volume discounts.

### N06. Material suitability advisor

**Priority: Medium | Effort: Large**

**Evidence and opportunity:** [Product](./shared/domain/types.ts) stores material as
free text and filament colors as options, without structured application guidance.

**MVP:** Add shop-reviewed material profiles and a short questionnaire about intended
use, environment and finish preference. Explain why a catalog product is suitable,
unsuitable or requires workshop review. Use maintained rules and manufacturer/test
evidence rather than unsupported generated safety claims.

**Acceptance:** Every recommendation exposes its basis and limitations. Unknown
requirements produce "needs review," not a guarantee. The feature never claims medical,
food-contact or load-bearing suitability without appropriate independent evidence.

**Boundary:** Product-selection guidance, not filament stock, reservations or printer capacity.

### N07. Version-pinned manufacturing job packages

**Priority: High | Effort: Large**

**Evidence and opportunity:** [Order items](./shared/domain/types.ts) snapshot appearance
and price but do not pin a model asset revision. [Model cleanup](./backend/src/db.ts)
currently considers live-product references.

**MVP:** Capture model/template revision and checksums when ordering. Provide an
administrator-only package containing the referenced assets, dimensions, quantity,
plate selections, filament mapping, prepared textures and a machine-readable manifest.
Retain assets referenced by order revisions even after catalog replacement/deletion.
Start with a handoff package, not automatically generated printer G-code.

**Acceptance:** An old order's package remains reproducible after its product changes.
The manifest identifies manual decoration work not baked into mesh geometry.
Exclude addresses, tracking tokens and unnecessary customer information.

**Boundary:** Manufacturing handoff and reproducibility, not invoices, reports or
orphan-media cleanup. Asset retention is required for this new order dependency.

### N08. Quality inspection and remake cases

**Priority: Medium | Effort: Large**

**Evidence and opportunity:** [AdminOrderPage](./frontend-admin/src/pages/admin/AdminOrderPage.tsx)
has a free-form note and whole-order status, but no unit-level quality or remake record.

**MVP:** Add a shop-defined inspection checklist, pass/fail outcomes and internal evidence
per order line or unit. Allow verified customers to report a defect within a configured
policy window. Administrators can create a linked remake job, explaining whether it
reuses the original specification or an explicitly approved correction.

**Acceptance:** A remake never overwrites the original order, quality decision or agreed
specification. Evidence is private and access-controlled. Failed inspection can block
the relevant fulfillment action.

**Boundary:** Aftercare and quality remediation, not public reviews/photo galleries,
payment refunds, shipping integration or analytics.

### N09. Modular component compatibility and replacement-part selection

**Priority: Medium | Effort: Large**

**Evidence and opportunity:** Current [multi-plate products](./shared/domain/types.ts)
sell selected plates as a complete set; there is no model of compatible components.

**MVP:** Let administrators define component families, interface versions and
shop-validated fit constraints. Offer compatible lids, bases or inserts and a deliberate
replacement-part purchase flow. If a plate becomes separately purchasable, define its
own price/model instead of dividing the existing set price arbitrarily.

**Acceptance:** An incompatible interface/scale is rejected on the backend. A separately
purchased component is represented explicitly in the order and manufacturing package.
No universal real-world fit guarantee is inferred from matching dimensions alone.

**Boundary:** Product compatibility and component commerce, not stock management,
historical-order reorder or promotions.

### N10. Design attribution and commercial-license records

**Priority: Medium | Effort: Medium**

**Evidence and opportunity:** [Product](./shared/domain/types.ts) and
[model uploads](./frontend-admin/src/pages/admin/ModelFileCard.tsx) have no structured
designer attribution or commercial-use permission record.

**MVP:** Attach designer/source, license identifier/version, attribution text and evidence
of commercial authorization to each model revision. Show required public attribution
on product pages. Require an explicit rights review before publication where configured,
and retain the applicable record with manufacturing revisions.

**Acceptance:** Publication can be blocked for a missing required rights record.
Changing a license does not rewrite historical records. An administrator's attestation
is labeled as such; the application does not automatically declare a license valid.

**Boundary:** Design provenance and permission workflow, not authentication roles or
customer-uploaded-model quarantine.

## Recommended sequencing

1. **Reduce everyday mistakes:** I01, I02, I07 and I10. These improve choices, cart edits,
   draft recovery and price consent without depending on new commercial infrastructure.
2. **Make editing and fulfillment deliberate:** I08 and I09, followed by I03 and I04.
   Explicit product/order revisions also prepare the application for N04 and N07.
3. **Improve personalization quality:** I05 and I06, then N04 and N05. Validate physical
   assumptions with the workshop before presenting printability guidance.
4. **Make production reproducible:** N07, then N08 and N10. Define asset-retention rules
   before exposing manufacturing downloads.
5. **Differentiate the product experience:** N01, N06, N09, then N02 and N03 after the
   relevant product metadata, geometry and compatibility contracts are established.

### Implementation constraints shared by these proposals

- Keep pure pricing/normalization/validation rules in shared domain code, not divergent
  frontend copies. Treat server data as authoritative.
- Version new customization, product and order fields. Preserve legacy carts, drafts
  and snapshots; identify historical data that cannot be reconstructed.
- Keep approval status, manufacturing status and payment status separate. Do not
  imply that the existing payment placeholder tracks offline payment.
- Never convert visual surface painting into a promise of manufactured relief or
  printer-ready geometry without an explicit production implementation.
- Use existing authenticated administration and guest-verification boundaries.
  New proof, quality and export surfaces must not expose private images or customer data.
- Add regression coverage at the owning layers and explicit acceptance checks for
  each proposal; these recommendations do not require a new testing framework.
