# Shared-code and logic migration status

The old recommendation to keep all domain logic duplicated is superseded.

- `shared/domain/` is the canonical source for products, orders, pricing, sizing, and
  validation types and helpers used across the applications.
- `shared/frontend/` holds browser-only utilities used by both frontends.
- The applications remain deployable independently, but use local re-exports and the
  `@app` alias where localization or services differ.
- Backend authorization and business validation remain server-authoritative.
- Effective configured surfaces, nested customization patches, and prepared-mesh
  lifecycles should continue to use explicit frontend helpers and regression tests.

A root npm workspace is available in `package.json`; application lockfiles remain
source-of-truth for individual deployments. Run tests from the affected application
because shared source is outside the application package boundary.
