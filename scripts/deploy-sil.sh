#!/usr/bin/env bash
# Deploy SIL from Google Cloud Shell in one checked step.
#
#   bash scripts/deploy-sil.sh           backend API only
#   bash scripts/deploy-sil.sh --site    backend API, then the SIL website
#
# Deploys only the current, clean, up-to-date main branch, after the backend
# tests pass and you type "yes". The API deploy changes the image only: it never
# changes the service's settings, service account or bucket (use
# deploy-sil-api-cloudrun.ps1 for first-time setup or settings changes).
set -euo pipefail

PROJECT="encompax-prod"
REGION="us-central1"
SERVICE="encompax-sil-api"
SITE_URL="https://encompax-sil.web.app"
RETRY_DELAY="${SIL_DEPLOY_RETRY_DELAY:-5}"

SITE=false
for arg in "$@"; do
  case "$arg" in
    --site) SITE=true ;;
    *) echo "Unknown option: $arg (use --site to also deploy the website)"; exit 2 ;;
  esac
done

stop() { echo; echo "STOPPED: $*"; exit 1; }
step() { echo; echo "== $*"; }

cd "$(dirname "$0")/.."

step "Checking the code"
branch="$(git rev-parse --abbrev-ref HEAD)"
[ "$branch" = "main" ] || stop "you're on '$branch'. Run: git checkout main && git pull"
[ -z "$(git status --porcelain)" ] || stop "there are local changes. Deploy only what's merged on main."
git fetch -q origin main || stop "couldn't reach GitHub to check main is up to date."
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || stop "this copy isn't the latest main. Run: git pull"
sha="$(git rev-parse --short HEAD)"
image="gcr.io/${PROJECT}/${SERVICE}:${sha}"
echo "main is at ${sha}: $(git log -1 --format=%s)"

if [ "$SITE" = true ]; then
  # The site must call SIL through its own /api rewrite. A build-time override
  # would point it somewhere else (the example file points at Encompax itself).
  for f in frontend/.env.production frontend/.env.production.local frontend/.env.local; do
    [ ! -e "$f" ] || stop "$f is present and could change where the site sends requests. Remove it, then rerun."
  done
  [ -z "${VITE_API_BASE_URL:-}" ] || stop "VITE_API_BASE_URL is set in this shell. Run: unset VITE_API_BASE_URL"
fi

step "Running the backend tests"
# Production runs Node 22. Cloud Shell often starts a new session on a newer
# Node, which refuses a package the backend installs, so switch this run to 22
# through nvm when it is installed, and stop on any other version.
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$(node_major)" != 22 ]; then
  nvm_sh="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ -s "$nvm_sh" ]; then
    set +u
    # shellcheck disable=SC1090
    . "$nvm_sh" >/dev/null 2>&1 && nvm use 22 >/dev/null 2>&1 && echo "Switched this run to Node $(node -v 2>/dev/null)."
    set -u
  fi
fi
[ "$(node_major)" = 22 ] || stop "Node 22 is needed, as in the production image (this shell has $(node -v 2>/dev/null || echo none)). Run: source ~/.nvm/nvm.sh && nvm install 22 && nvm use 22, then rerun."
( cd backend && npm ci --no-audit --no-fund && npx prisma generate && npm test ) || stop "tests failed. Nothing was built or deployed."

step "Ready to deploy"
echo "  Project:  ${PROJECT}"
echo "  Service:  ${SERVICE} (${REGION})"
echo "  Image:    ${image}"
[ "$SITE" = true ] && echo "  Website:  hosting:sil"
read -r -p "Type yes to deploy: " answer
[ "$answer" = "yes" ] || stop "not confirmed. Nothing was built or deployed."

step "Building the image"
gcloud builds submit backend --tag "$image" --project "$PROJECT" || stop "the build failed. Nothing was deployed."

step "Deploying the API"
gcloud run deploy "$SERVICE" --image "$image" --region "$REGION" --project "$PROJECT" --quiet \
  || stop "the deploy failed. The previous revision is still serving."

step "Checking what's live"
served="$(gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT" \
  --format='value(spec.template.spec.containers[0].image)')"
revision="$(gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT" \
  --format='value(status.latestReadyRevisionName)')"
[ "$served" = "$image" ] || stop "Cloud Run is set to '${served}', not ${image}."
live=""
for _ in 1 2 3 4 5 6; do
  live="$(curl -fsS -m 10 "${SITE_URL}/api/health" 2>/dev/null | sed -n 's/.*"revision":"\([^"]*\)".*/\1/p')" || true
  [ "$live" = "$revision" ] && break
  sleep "$RETRY_DELAY"
done
[ "$live" = "$revision" ] || stop "the API through ${SITE_URL} reports revision '${live:-no answer}', expected ${revision}."
echo "API live: revision ${revision}, image ${image}"

if [ "$SITE" = true ]; then
  step "Building the website"
  ( cd frontend && npm ci --no-audit --no-fund && npm run build ) || stop "the website build failed. The API is deployed; the website is unchanged."
  step "Deploying the website"
  firebase deploy --only hosting:sil --project "$PROJECT" || stop "the website deploy failed. The API is deployed; the website is unchanged."
  curl -fsS -m 10 -o /dev/null "${SITE_URL}/" || stop "the website didn't answer after deploying."
  echo "Website live: ${SITE_URL}"
fi

step "Done"
echo "Next, run the live test:"
echo "  cd ~/Encompax-core/backend && node scripts/sil-live-loop-test.js --confirm-live"
