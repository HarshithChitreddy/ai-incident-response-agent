#!/usr/bin/env bash
# Deploy the public demo to Cloud Run.
#
#   GOOGLE_CLOUD_PROJECT=<project> deploy/cloudrun/deploy.sh            # only you can open it
#   GOOGLE_CLOUD_PROJECT=<project> deploy/cloudrun/deploy.sh --public   # let anyone open it
#   GOOGLE_CLOUD_PROJECT=<project> deploy/cloudrun/deploy.sh --stop     # close it to visitors
set -euo pipefail
cd "$(dirname "$0")/../.."

export PROJECT="${GOOGLE_CLOUD_PROJECT:?set GOOGLE_CLOUD_PROJECT}"
REGION="${REGION:-us-central1}"
SERVICE=ai-incident-response-agent
ACCOUNT_NAME=incident-demo
export SERVICE_ACCOUNT="$ACCOUNT_NAME@$PROJECT.iam.gserviceaccount.com"
export IMAGES="$REGION-docker.pkg.dev/$PROJECT/$SERVICE"
gc() { gcloud --project "$PROJECT" --quiet "$@"; }

if [[ "${1:-}" == "--public" ]]; then
  gc run services add-iam-policy-binding "$SERVICE" --region "$REGION" \
    --member=allUsers --role=roles/run.invoker >/dev/null
  gc run services describe "$SERVICE" --region "$REGION" --format='value(status.url)'
  exit
fi

if [[ "${1:-}" == "--stop" ]]; then
  gc run services remove-iam-policy-binding "$SERVICE" --region "$REGION" \
    --member=allUsers --role=roles/run.invoker >/dev/null
  echo "$SERVICE is closed to visitors"
  exit
fi

TAG="$(git rev-parse --short HEAD)-$(date +%s)"
export TAG

gc services enable run.googleapis.com artifactregistry.googleapis.com aiplatform.googleapis.com
gc artifacts repositories describe "$SERVICE" --location "$REGION" >/dev/null 2>&1 ||
  gc artifacts repositories create "$SERVICE" --location "$REGION" --repository-format=docker

# The demo's own identity: it can call Gemini and nothing else
gc iam service-accounts describe "$SERVICE_ACCOUNT" >/dev/null 2>&1 ||
  gc iam service-accounts create "$ACCOUNT_NAME" --display-name="Incident agent demo"
gc projects add-iam-policy-binding "$PROJECT" --condition=None \
  --member="serviceAccount:$SERVICE_ACCOUNT" --role=roles/aiplatform.user >/dev/null

gc auth configure-docker "$REGION-docker.pkg.dev"
docker buildx build --platform linux/amd64 --push -t "$IMAGES/web:$TAG" frontend &
WEB=$!
docker buildx build --platform linux/amd64 --push -t "$IMAGES/api:$TAG" -f deploy/cloudrun/backend.Dockerfile .
wait "$WEB"

MANIFEST="$(mktemp)"
trap 'rm -f "$MANIFEST"' EXIT
python3 -c 'import os,sys,string; print(string.Template(sys.stdin.read()).substitute(os.environ))' \
  < deploy/cloudrun/service.yaml > "$MANIFEST"
gc run services replace "$MANIFEST" --region "$REGION" --dry-run
gc run services replace "$MANIFEST" --region "$REGION"
