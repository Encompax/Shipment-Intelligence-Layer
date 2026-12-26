# SIL API Production Deploy

SIL frontend hosting and SIL backend API deploy separately (one script can do both):

- Frontend: Firebase Hosting site `encompax-sil`, custom domain `sil.encompax.io`.
- Backend API: Cloud Run service such as `encompax-sil-api`.
- Frontend API base: unset. The site calls `/api` on its own domain and Firebase Hosting forwards it to `encompax-sil-api`.

## Current Boundary

The backend keeps Prisma/SQLite for local development only. In production
(Firestore-primary mode) intake profiles, upload metadata, queued requests, loads,
carriers, lanes, market rates, shipments, postings, bids and LEAN records live in
Firestore with the workspace, governance, workflow and document metadata, so they
survive restarts. Original intake files require private Cloud Storage. See
[the durable intake rollout](SIL_DURABLE_INTAKE.md).

## Routine Deploy (Cloud Shell)

For code changes merged to `main`:

```bash
cd ~/Shipment-Intelligence-Layer && git pull
```
```bash
bash scripts/deploy-sil.sh
```

Add `--site` when the website (`frontend/`) changed as well:

```bash
bash scripts/deploy-sil.sh --site
```

The script needs Node 22, as in the production image. Cloud Shell often starts a
new session on a newer Node, so the script switches its own run to 22 through nvm
when 22 is installed (`nvm install 22` once), and otherwise stops before anything
runs. `.nvmrc` also lets `nvm use` pick 22. It stops, with a plain message, unless it is on
a clean `main` that matches GitHub. It runs the backend tests, shows the project, service and image
(tagged with the commit) and waits for you to type `yes`. It then builds the image,
deploys it, and checks that Cloud Run is set to that image and that
`https://encompax-sil.web.app/api/health` reports the new revision. The API
deploy changes the image only: the service's settings, service account and
bucket are left as they are. With `--site` it then builds the website and deploys
only `hosting:sil`. It refuses to build the website when `VITE_API_BASE_URL` is
set or a `frontend/.env.production`, `.env.production.local` or `.env.local` file
exists, because the site must call SIL through its own `/api` rewrite. When it
finishes it prints the live-test command.

`/api/health` returns the serving Cloud Run revision (`"revision"`), or
`"local"` outside Cloud Run.

## First-Time Setup and Settings Changes

`scripts/deploy-sil-api-cloudrun.ps1` (PowerShell) sets the service account,
public access and environment values as well as the image. Use it only to set up
the service or change those settings; it requires the private upload bucket:

```powershell
.\scripts\deploy-sil-api-cloudrun.ps1 -UploadBucket "YOUR-PRIVATE-INTAKE-BUCKET"
```

Environment values it manages:

```text
ALLOWED_ORIGINS=https://sil.encompax.io,http://localhost:5173
ENCOMPAX_API_BASE_URL=https://api.encompax.io/api
SIL_FIRESTORE_ENABLED=true
SIL_FIRESTORE_PRIMARY_ENABLED=true
SIL_FIRESTORE_PROJECT_ID=encompax-prod
SIL_UPLOAD_BUCKET=YOUR-PRIVATE-INTAKE-BUCKET
```

## Website Hosting

The SIL website calls `/api/...` on its own domain, and Firebase Hosting
forwards those requests to `encompax-sil-api` (see `firebase.json`). Build it
without `VITE_API_BASE_URL`; setting it to the Encompax API would send SIL's
requests to Encompax instead. `frontend/.env.production.example` is for a
separately hosted API only.

Do not deploy this repository's legacy Firestore rules to the shared project.
Encompax-core owns the production rules. No rule change is required for these
API-only nested collections. Ordinary account creation and uploads do not
require a hosting deploy or API revision. Code changes do.

If Firebase CLI is not on PATH, use the known local Firebase CLI cache path already used for Encompax deploys.

## Operator Exports

Transportation Command now supports browser-generated print packets:

- Bill of Lading
- Shipment Manifest
- Dispatch Packet

Future export candidates:

- Rate confirmation
- Carrier tender packet
- Proof-of-delivery evidence packet
- Exception/governance audit record
- CSV exports for loads, bids, carrier scorecards, and lane rates
