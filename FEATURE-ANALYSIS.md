# PrintForge feature analysis

## Current feature set

PrintForge is a made-to-order 3D-printing storefront split into a customer SPA,
administrator SPA, Express API (SQLite locally, MongoDB in production), and shared domain/frontend code.

### Customer storefront

- Published-product catalog with real STL/3MF thumbnails, product photos, categories,
  starting prices, color swatches, engraving/texture badges, lazy rendering, and cached
  thumbnails.
- Product configurator with proportional dimensions, quantity, filament selection,
  per-part recoloring, engraving text/font/color, uploaded relief textures, and a live
  3D preview.
- Multi-plate Bambu/Orca 3MF products sold as one set, with independent appearances per
  plate and one shared scale.
- Rich sanitized descriptions with image/video carousels, inline media, YouTube/Vimeo
  embeds, direct video playback, animation, touch behavior, and reduced-motion support.
- Persistent local cart and versioned per-product drafts, including repair of choices
  invalidated by later product edits.
- Checkout collecting customer, shipping, phone, and workshop-note information. The
  backend recalculates trusted prices and returns a human-readable order number.
- English and Polish static localization with locale-aware numbers and plurals.

### Administration

- Admin authentication, protected routes, and session-scoped credentials.
- Product search, create/edit, publish/unpublish, duplicate, delete, and authenticated
  preview of unpublished products.
- STL/3MF upload and local analysis of dimensions, volume, colors, objects, and plates.
- Product pricing, fixed fees, filament surcharges, engraving rules, texture fees,
  production time, and plate selection.
- WYSIWYG descriptions, multi-image upload, linked/uploaded media, media placement and
  reordering, alternative text, and sanitized storage.
- Administrator-defined text and texture placement for root products and individual
  plates.
- Order search/filtering, totals, detailed manufacturing snapshots, customer details,
  texture images, price breakdowns, status changes, internal notes, and deletion.

### Backend and platform

- Public product and asset APIs plus authenticated product, order, model, and media
  operations.
- MongoDB/GridFS or SQLite persistence with reference-aware model cleanup.
- Server-authoritative normalization, validation, pricing, and immutable order snapshots.
- CORS origin allowlisting, upload limits, file-signature checks, HTML sanitization, and
  localized validation errors.
- Shared code separated into `shared/domain` and `shared/frontend`.
- Strong automated coverage: 105 backend, 206 customer, and 218 administrator tests were
  passing at the time of this analysis.

## 10 improvements to existing functionality

### 1. Add catalog discovery controls

**Priority: High**

Add search, category filters, price filters, capability filters, and sorting. The current
catalog renders every published product without discovery controls and will become harder
to navigate as it grows.

### 2. Move filtering and pagination to the API

**Priority: High**

Admin product and order searches currently filter fully loaded arrays. Add server-side
queries, sorting, cursor pagination, result counts, and database indexes so these screens
continue to perform with larger catalogs and order histories.

### 3. Replace the shared admin key with user authentication

**Priority: High**

One token currently provides all administrative access. Use hashed credentials or an
identity provider, secure HTTP-only sessions, expiration, logout/revocation, rate-limited
login, and auditable authentication events.

### 4. Harden the production API

**Priority: High**

Add request throttling, security headers, structured request IDs, stricter proxy
configuration, upload abuse controls, operational health checks, and production-safe
logging. These are especially important for public order and asset endpoints.

### 5. Improve checkout address and delivery validation

**Priority: High**

Replace free-text country handling with a country selector, country-specific postal
validation, normalized phone handling, optional address verification, and explicit
delivery methods. Show the complete delivery cost and estimate before order submission.

### 6. Add orphan-media lifecycle management

**Priority: Medium**

Description uploads intentionally survive cancellation and product deletion, which can
grow GridFS indefinitely. Add reference tracking, an admin media library, unused-file
reports, retention windows, and safe cleanup jobs.

### 7. Optimize 3D bundle size and rendering

**Priority: Medium**

The customer production build reports a chunk above 500 KB. Split STL and 3MF parsers,
defer painting and font dependencies, parse large files in workers, cache analyzed
geometry, and enforce model complexity budgets to reduce startup and main-thread stalls.

### 8. Add end-to-end and accessibility testing

**Priority: Medium**

Critical real-browser flows should cover customer configuration through checkout and
admin upload through publication. Add keyboard-only tests, screen-reader assertions,
automated axe checks, responsive checks, WebGL fallbacks, and performance budgets.

### 9. Make language and currency runtime-selectable

**Priority: Medium**

English/Polish and USD are currently build-time choices. Add a runtime locale switch,
translated catalog fields, configurable currencies, and consistent preference storage
to avoid maintaining separate deployments for each locale.

### 10. Formalize shared packages and update stale documentation

**Priority: Medium**

Applications depend on relative `../shared` source and aliases rather than a versioned
workspace package. Introduce a root workspace with explicit packages and unified CI.
Rewrite or archive `LOGIC-UNIFICATION-PLAN.md`, whose old recommendation against shared
code is superseded and can mislead maintainers.

## 10 features to add

### 1. Online payments

**Priority: High**

Integrate Stripe or another provider using server-created payment intents, idempotent
webhooks, refunds, payment-state history, and currency-safe minor units. Keep payment
state separate from manufacturing state.

### 2. Customer accounts and order tracking

**Priority: High**

Add optional registration/login, saved addresses, order history, secure order-detail
pages, reorder, downloadable invoices, and guest-order lookup using an order number plus
a verification token.

### 3. Shipping, tax, and delivery estimates

**Priority: High**

Add shipping zones and methods, weight- or volume-based rates, local pickup, tax/VAT
rules, delivery estimates, and a complete checkout total before payment.

### 4. Automated customer notifications

**Priority: High**

Send localized order confirmations and status-change emails, optional SMS, shipment
tracking links, and payment notifications. Use retryable background jobs and show
notification history to administrators.

### 5. Customer model upload and quote workflow

**Priority: High**

Let customers upload STL/3MF files for automated analysis, choose materials and options,
receive an estimate, and submit a quote request. Add quarantine, strict file/complexity
limits, and manual admin approval before ordering.

### 6. Inventory and capacity management

**Priority: Medium**

Track filament stock by color/material, reserve stock for paid orders, flag shortages,
estimate printer capacity, calculate dynamic lead times, and prevent impossible
fulfillment promises.

### 7. Discounts, coupons, and promotions

**Priority: Medium**

Support percentage and fixed discounts, minimum spend, expiration, usage limits,
product/category targeting, free shipping, and server-authoritative discount calculation
with immutable order snapshot lines.

### 8. Favorites, saved configurations, and sharing

**Priority: Medium**

Add wishlists, named saved configurations, shareable configuration URLs, configuration
duplication, and restoration across devices for signed-in customers.

### 9. Reviews and a customer print gallery

**Priority: Medium**

Add verified-purchase ratings, moderated reviews, customer-uploaded photos, admin
approval, featured builds, and aggregate ratings on catalog cards.

### 10. Business dashboard and reporting

**Priority: Medium**

Provide revenue and order trends, conversion funnel data, best-selling products and
options, filament usage forecasts, average production time, cancellation reasons, CSV
exports, and date/status/category filters.

## Recommended delivery order

1. **Foundation:** real admin authentication, rate limiting, observability, server
   pagination, and shared workspace packaging.
2. **Commercial completeness:** shipping/tax calculation, online payments, and customer
   notifications.
3. **Customer retention:** accounts/order tracking, saved configurations, favorites,
   and reviews.
4. **Operational scale:** inventory/capacity, dashboards, media cleanup, and browser
   performance.
5. **Growth:** customer-uploaded model quotes, promotions, additional locales, and
   currencies.
