# PrintForge: three applications

| Application | Directory | Development URL |
|---|---|---|
| Backend API and MongoDB | [backend](backend/) | http://localhost:3001/api |
| Customer storefront | [frontend-client](frontend-client/) | http://localhost:5173 |
| Administration | [frontend-admin](frontend-admin/) | http://localhost:5174 |

Each application has its own package manifest, lockfile, dependencies, environment
configuration and tests. A root npm workspace lists all three applications for unified
developer tooling. Common source lives in [shared](shared/): `domain/` contains
code used by the backend and both frontends, and `frontend/` contains browser-only code
used by both frontends. Local re-exports preserve existing import paths; frontend shared
modules use the `@app` alias for application-specific localization and services.
There is no root build or shared build step. Keep `shared/` alongside the
applications when installing, building or running them. The deployed applications
communicate over HTTP; checkout pricing and validation remain authoritative on the server.

## Start locally

Requires Node 22+, npm and MongoDB. Run each application in a separate terminal.

```bash
cd backend
npm ci
cp .env.example .env
# Replace ADMIN_TOKEN in .env with a unique secret.
docker compose up -d
npm run dev
```

```bash
cd frontend-client
npm ci
cp .env.example .env
npm run dev
```

```bash
cd frontend-admin
npm ci
cp .env.example .env
npm run dev
```

The admin root redirects to `/admin`; sign in there using the backend's `ADMIN_TOKEN`.
The customer application has no administration routes, admin token handling or product
mutation endpoints. Unpublished product previews live inside the admin application.
Existing MongoDB data, customer cart and per-product browser drafts keep their previous
formats. To retain browser drafts, continue hosting the shop at its existing origin.
The backend's Compose project name retains the original development MongoDB volume.

## Build and test

Inside **each** application directory:

```bash
npm test
npm run build
```

The backend build type-checks its TypeScript server and shared domain source; production starts with
`npm start`. Each frontend build creates its own `dist/`; `npm run preview` serves a
local preview (customer port 4173, admin port 4174).

To regenerate the bundled demo models, install the customer frontend's dependencies
and run `node scripts/generate-demo-models.mjs` from the repository root. Models are
written to `backend/public/models/`; an optional directory argument selects a separate
output directory for inspecting regenerated assets without overwriting bundled files.

## Deploy separately

- Deploy the backend together with `shared/domain/`, preserving their relative paths, as
  a Node application with MongoDB; it serves `/api` and its own
  demo assets under `/models`, never an HTML frontend.
- Build each frontend with `shared/` available and `VITE_API_URL=https://api.example.com/api`, and host its
  `dist/` independently, rewriting non-file routes to that frontend's `index.html`.
- Set the backend's `CORS_ORIGINS` to the exact storefront and admin origins, separated
  by commas, without paths or trailing slashes.
- Set admin `VITE_STOREFRONT_URL` to the customer application's URL.
- Uploaded `/api/model-files/...` and bundled `/models/...` URLs resolve against the API
  origin. Existing database URLs do not need rewriting.
- Alternatively, keep `VITE_API_URL=/api` and configure each web host to proxy `/api`
  and `/models` to the backend. Development and preview servers already do this using
  their own `API_PROXY_TARGET`.
- Never put `ADMIN_TOKEN` in any `VITE_*` variable: frontend environment values are public.

Feature and API details are documented separately in each application's README.

## Additional-feature MVPs

The [additional analysis](FEATURE-ANALYSIS-ADDITIONAL.md) defines the implemented
workflow scope. Product and order revisions protect concurrent edits, checkout requires
review of authoritative prices, and manufacturing handoff retains the ordered asset
versions. Configuration history, cart-line editing, batch lettering and texture
preparation are available in the storefront.

Advanced product capabilities are opt-in shop metadata: measured engraving guidance,
an approved organizer template, reviewed material profiles, component interfaces and
design-rights attestations. No material recommendation guarantees safety-critical
suitability. True-scale AR uses WebXR hit testing on compatible secure-context devices;
single-model STL and organizer exports are supported, with a dimensioned preview
fallback. AR omits private personalization and is not a printer-ready decoration export.
