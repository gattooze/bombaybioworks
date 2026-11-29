#!/usr/bin/env bash
# Deploy the Hivemind mailer to Cloud Run and schedule it every minute.
# Run from Cloud Shell as a project owner:  bash hivemind/mailer/deploy.sh
# Safe to re-run. It sends nothing until a Workspace admin authorises the client ID it prints.
set -euo pipefail
P=${PROJECT:-bombay-bioworks}
R=${REGION:-asia-south1}
SA=hivemind-mailer@$P.iam.gserviceaccount.com
SCHED=hivemind-scheduler@$P.iam.gserviceaccount.com
cd "$(dirname "$0")/.."   # hivemind/

echo "1/6 Enabling APIs"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  gmail.googleapis.com iamcredentials.googleapis.com cloudscheduler.googleapis.com --project "$P"

echo "2/6 Service accounts"
gcloud iam service-accounts describe "$SA" --project "$P" >/dev/null 2>&1 \
  || gcloud iam service-accounts create hivemind-mailer --display-name "Hivemind mailer" --project "$P"
gcloud iam service-accounts describe "$SCHED" --project "$P" >/dev/null 2>&1 \
  || gcloud iam service-accounts create hivemind-scheduler --display-name "Hivemind scheduler" --project "$P"
gcloud projects add-iam-policy-binding "$P" --member "serviceAccount:$SA" --role roles/datastore.user --condition None --format none
# Lets the mailer sign its own JWT for domain-wide delegation, so no key file exists anywhere.
gcloud iam service-accounts add-iam-policy-binding "$SA" --member "serviceAccount:$SA" --role roles/iam.serviceAccountTokenCreator --project "$P" --format none
NUM=$(gcloud projects describe "$P" --format 'value(projectNumber)')
gcloud projects add-iam-policy-binding "$P" --member "serviceAccount:$NUM-compute@developer.gserviceaccount.com" --role roles/run.builder --condition None --format none

echo "3/6 Building and deploying (3 to 5 minutes)"
cp mailer/Dockerfile Dockerfile
trap 'rm -f Dockerfile' EXIT
# Private service: only callers with run.invoker (the scheduler) can reach it.
gcloud run deploy hivemind-mailer --source . --project "$P" --region "$R" \
  --service-account "$SA" --no-allow-unauthenticated \
  --min-instances 0 --max-instances 1 --concurrency 1 --memory 256Mi --timeout 120 --quiet
gcloud run services add-iam-policy-binding hivemind-mailer --region "$R" --project "$P" \
  --member "serviceAccount:$SCHED" --role roles/run.invoker --format none

echo "4/6 Scheduler (every minute)"
URL=$(gcloud run services describe hivemind-mailer --project "$P" --region "$R" --format 'value(status.url)')
if gcloud scheduler jobs describe hivemind-mailer --location "$R" --project "$P" >/dev/null 2>&1; then
  gcloud scheduler jobs update http hivemind-mailer --location "$R" --project "$P" --schedule "* * * * *" \
    --uri "$URL/run" --http-method POST --oidc-service-account-email "$SCHED" --oidc-token-audience "$URL" --quiet
else
  gcloud scheduler jobs create http hivemind-mailer --location "$R" --project "$P" --schedule "* * * * *" \
    --uri "$URL/run" --http-method POST --oidc-service-account-email "$SCHED" --oidc-token-audience "$URL" --quiet
fi

echo "5/6 Client ID for domain-wide delegation"
CID=$(gcloud iam service-accounts describe "$SA" --project "$P" --format 'value(oauth2ClientId)')
echo
echo "   Client ID:  $CID"
echo "   Scope:      https://www.googleapis.com/auth/gmail.send"
echo
echo "   In admin.google.com: Security > Access and data control > API controls >"
echo "   Manage domain-wide delegation > Add new. Paste both. Only gmail.send, nothing else."
echo
echo "6/6 Done. Drafts send only after approval in Hivemind. Logs:"
echo "   gcloud run services logs read hivemind-mailer --region $R --project $P --limit 20"
