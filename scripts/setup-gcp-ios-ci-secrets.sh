#!/usr/bin/env bash
# One-time setup & per-app onboarding for sharing iOS TestFlight CI secrets across
# GitHub repositories via Google Cloud Secret Manager + GitHub OIDC (Workload Identity Federation).
#
# Run locally on your Mac (requires `gcloud` and `gh` authenticated):
#
#   1) First-time shared setup + Robin onboarding:
#      ./scripts/setup-gcp-ios-ci-secrets.sh \
#        --project robin-evergreen \
#        --owner billylo1 \
#        --cert-p12 ~/path/to/AppleDistribution.p12 \
#        --app robin \
#        --repo billylo1/Robin \
#        --plist ios/Robin/GoogleService-Info.plist \
#        --xcconfig ios/Config.xcconfig
#
#   2) Onboarding any additional iOS repo later (reuses all shared Apple secrets):
#      ./scripts/setup-gcp-ios-ci-secrets.sh \
#        --project robin-evergreen \
#        --owner billylo1 \
#        --skip-shared \
#        --app hopper \
#        --repo billylo1/Hopper \
#        --plist ../Hopper/Hopper/GoogleService-Info.plist \
#        --xcconfig ../Hopper/Config.xcconfig

set -euo pipefail

PROJECT_ID="robin-evergreen"
GITHUB_OWNER="billylo1"
POOL_ID="github-actions"
PROVIDER_ID="github"
SA_NAME="github-ios-ci"

SKIP_SHARED=0
SETUP_CURSOR_SA=0
CURSOR_SA_NAME="cursor-cloud-agent"
APP_SLUG=""
GITHUB_REPO=""
PLIST_PATH=""
XCCONFIG_PATH=""
CERT_P12_PATH=""
CERT_PASSWORD="${IOS_DISTRIBUTION_CERT_PASSWORD:-}"
ASC_KEY_ID="${APP_STORE_CONNECT_KEY_ID:-}"
ASC_ISSUER_ID="${APP_STORE_CONNECT_ISSUER_ID:-}"
ASC_KEY_PATH="${APP_STORE_CONNECT_KEY_PATH:-}"
SENTRY_AUTH_TOKEN_VAL="${SENTRY_AUTH_TOKEN:-}"

usage() {
  sed -n '2,27p' "$0"
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --owner) GITHUB_OWNER="$2"; shift 2 ;;
    --pool) POOL_ID="$2"; shift 2 ;;
    --provider) PROVIDER_ID="$2"; shift 2 ;;
    --sa) SA_NAME="$2"; shift 2 ;;
    --skip-shared) SKIP_SHARED=1; shift ;;
    --cursor-sa) SETUP_CURSOR_SA=1; shift ;;
    --app) APP_SLUG="$2"; shift 2 ;;
    --repo) GITHUB_REPO="$2"; shift 2 ;;
    --plist) PLIST_PATH="$2"; shift 2 ;;
    --xcconfig) XCCONFIG_PATH="$2"; shift 2 ;;
    --cert-p12) CERT_P12_PATH="$2"; shift 2 ;;
    --cert-password) CERT_PASSWORD="$2"; shift 2 ;;
    --asc-key-id) ASC_KEY_ID="$2"; shift 2 ;;
    --asc-issuer-id) ASC_ISSUER_ID="$2"; shift 2 ;;
    --asc-key-path) ASC_KEY_PATH="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Unknown option: $1" >&2; usage ;;
  esac
done

command -v gcloud >/dev/null 2>&1 || { echo "Error: gcloud CLI is required." >&2; exit 1; }
command -v gh >/dev/null 2>&1 || { echo "Error: gh CLI is required." >&2; exit 1; }

# Auto-load fastlane/.env if present for ASC credentials
if [[ -f "fastlane/.env" ]]; then
  while IFS='=' read -r k v; do
    [[ -z "$k" || "$k" =~ ^[[:space:]]*# ]] && continue
    v="${v%\"}"
    v="${v#\"}"
    v="${v%\'}"
    v="${v#\'}"
    case "$k" in
      APP_STORE_CONNECT_KEY_ID) [[ -z "$ASC_KEY_ID" ]] && ASC_KEY_ID="$v" ;;
      APP_STORE_CONNECT_ISSUER_ID) [[ -z "$ASC_ISSUER_ID" ]] && ASC_ISSUER_ID="$v" ;;
      APP_STORE_CONNECT_KEY_PATH) [[ -z "$ASC_KEY_PATH" ]] && ASC_KEY_PATH="$v" ;;
    esac
  done < "fastlane/.env"
fi

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
CURSOR_SA_EMAIL="${CURSOR_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
WIF_PROVIDER="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/providers/${PROVIDER_ID}"

grant_secret_accessor() {
  local name="$1"
  gcloud secrets add-iam-policy-binding "$name" \
    --project="$PROJECT_ID" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" >/dev/null
  if [[ "$SETUP_CURSOR_SA" -eq 1 ]]; then
    gcloud secrets add-iam-policy-binding "$name" \
      --project="$PROJECT_ID" \
      --member="serviceAccount:${CURSOR_SA_EMAIL}" \
      --role="roles/secretmanager.secretAccessor" >/dev/null
  fi
}

upsert_secret_string() {
  local name="$1"
  local value="$2"
  if ! gcloud secrets describe "$name" --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud secrets create "$name" --project="$PROJECT_ID" --replication-policy="automatic" >/dev/null
  fi
  printf '%s' "$value" | gcloud secrets versions add "$name" --project="$PROJECT_ID" --data-file=- >/dev/null
  grant_secret_accessor "$name"
  echo "  ✓ Secret '$name' updated and granted to $SA_EMAIL"
}

upsert_secret_file() {
  local name="$1"
  local filepath="$2"
  filepath="${filepath/#\~/$HOME}"
  if [[ ! -f "$filepath" ]]; then
    echo "Error: file not found for secret '$name': $filepath" >&2
    exit 1
  fi
  if ! gcloud secrets describe "$name" --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud secrets create "$name" --project="$PROJECT_ID" --replication-policy="automatic" >/dev/null
  fi
  gcloud secrets versions add "$name" --project="$PROJECT_ID" --data-file="$filepath" >/dev/null
  grant_secret_accessor "$name"
  echo "  ✓ Secret '$name' uploaded from $filepath and granted to $SA_EMAIL"
}

if [[ "$SETUP_CURSOR_SA" -eq 1 ]]; then
  echo "==> Ensuring Cursor Cloud Agent service account '$CURSOR_SA_EMAIL' exists..."
  if ! gcloud iam service-accounts describe "$CURSOR_SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$CURSOR_SA_NAME" \
      --project="$PROJECT_ID" \
      --display-name="Cursor Cloud Agent (iOS Secrets)"
  fi
  if [[ "$SKIP_SHARED" -eq 1 ]]; then
    for s in ios-asc-key-id ios-asc-issuer-id ios-asc-key-p8 ios-dist-cert-p12 ios-dist-cert-password sentry-auth-token; do
      if gcloud secrets describe "$s" --project="$PROJECT_ID" >/dev/null 2>&1; then
        gcloud secrets add-iam-policy-binding "$s" \
          --project="$PROJECT_ID" \
          --member="serviceAccount:${CURSOR_SA_EMAIL}" \
          --role="roles/secretmanager.secretAccessor" >/dev/null
      fi
    done
  fi
fi

if [[ "$SKIP_SHARED" -eq 0 ]]; then
  echo "==> Enabling required GCP APIs on project '$PROJECT_ID'..."
  gcloud services enable \
    iam.googleapis.com \
    iamcredentials.googleapis.com \
    secretmanager.googleapis.com \
    sts.googleapis.com \
    --project="$PROJECT_ID"

  echo "==> Ensuring service account '$SA_EMAIL' exists..."
  if ! gcloud iam service-accounts describe "$SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$SA_NAME" \
      --project="$PROJECT_ID" \
      --display-name="GitHub Actions iOS CI"
  fi

  echo "==> Ensuring Workload Identity Pool '$POOL_ID' and GitHub OIDC provider '$PROVIDER_ID' exist..."
  if ! gcloud iam workload-identity-pools describe "$POOL_ID" \
      --project="$PROJECT_ID" --location="global" >/dev/null 2>&1; then
    gcloud iam workload-identity-pools create "$POOL_ID" \
      --project="$PROJECT_ID" \
      --location="global" \
      --display-name="GitHub Actions"
  fi

  # Restrict OIDC tokens to main branch or release tags owned by $GITHUB_OWNER.
  ATTR_CONDITION="assertion.repository_owner == '${GITHUB_OWNER}' && (assertion.ref == 'refs/heads/main' || assertion.ref_type == 'tag')"

  if ! gcloud iam workload-identity-pools providers describe "$PROVIDER_ID" \
      --project="$PROJECT_ID" --location="global" --workload-identity-pool="$POOL_ID" >/dev/null 2>&1; then
    gcloud iam workload-identity-pools providers create-oidc "$PROVIDER_ID" \
      --project="$PROJECT_ID" \
      --location="global" \
      --workload-identity-pool="$POOL_ID" \
      --display-name="GitHub OIDC" \
      --issuer-uri="https://token.actions.githubusercontent.com" \
      --attribute-mapping="google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref,attribute.ref_type=assertion.ref_type" \
      --attribute-condition="$ATTR_CONDITION"
  else
    gcloud iam workload-identity-pools providers update-oidc "$PROVIDER_ID" \
      --project="$PROJECT_ID" \
      --location="global" \
      --workload-identity-pool="$POOL_ID" \
      --attribute-condition="$ATTR_CONDITION"
  fi

  echo "==> Allowing repositories owned by '${GITHUB_OWNER}' to impersonate '$SA_EMAIL'..."
  gcloud iam service-accounts add-iam-policy-binding "$SA_EMAIL" \
    --project="$PROJECT_ID" \
    --role="roles/iam.workloadIdentityUser" \
    --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.repository_owner/${GITHUB_OWNER}" >/dev/null

  echo "==> Uploading shared Apple signing & App Store Connect secrets..."
  if [[ -z "$ASC_KEY_ID" ]]; then
    read -r -p "App Store Connect Key ID: " ASC_KEY_ID
  fi
  if [[ -z "$ASC_ISSUER_ID" ]]; then
    read -r -p "App Store Connect Issuer ID: " ASC_ISSUER_ID
  fi
  if [[ -z "$ASC_KEY_PATH" ]]; then
    read -r -p "Path to App Store Connect .p8 key file: " ASC_KEY_PATH
  fi
  if [[ -z "$CERT_P12_PATH" ]]; then
    read -r -p "Path to Apple Distribution .p12 certificate: " CERT_P12_PATH
  fi
  if [[ -z "$CERT_PASSWORD" ]]; then
    read -r -s -p "Password for Apple Distribution .p12: " CERT_PASSWORD
    echo ""
  fi

  upsert_secret_string "ios-asc-key-id" "$ASC_KEY_ID"
  upsert_secret_string "ios-asc-issuer-id" "$ASC_ISSUER_ID"
  upsert_secret_file "ios-asc-key-p8" "$ASC_KEY_PATH"
  upsert_secret_file "ios-dist-cert-p12" "$CERT_P12_PATH"
  upsert_secret_string "ios-dist-cert-password" "$CERT_PASSWORD"

  if [[ -n "$SENTRY_AUTH_TOKEN_VAL" ]]; then
    upsert_secret_string "sentry-auth-token" "$SENTRY_AUTH_TOKEN_VAL"
  fi
fi

if [[ -n "$APP_SLUG" ]]; then
  echo "==> Uploading per-app secrets for '${APP_SLUG}'..."
  if [[ -n "$PLIST_PATH" ]]; then
    upsert_secret_file "${APP_SLUG}-ios-google-service-info-plist" "$PLIST_PATH"
  fi
  if [[ -n "$XCCONFIG_PATH" ]]; then
    upsert_secret_file "${APP_SLUG}-ios-config-xcconfig" "$XCCONFIG_PATH"
  fi
fi

if [[ -n "$GITHUB_REPO" ]]; then
  echo "==> Configuring non-secret GitHub Actions variables on '${GITHUB_REPO}'..."
  gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo "$GITHUB_REPO" --body "$WIF_PROVIDER"
  gh variable set GCP_SERVICE_ACCOUNT --repo "$GITHUB_REPO" --body "$SA_EMAIL"
  if [[ -n "$APP_SLUG" && "$APP_SLUG" != "robin" ]]; then
    gh variable set IOS_APP_SECRET_PREFIX --repo "$GITHUB_REPO" --body "$APP_SLUG"
  fi
  echo "  ✓ Set GCP_WORKLOAD_IDENTITY_PROVIDER and GCP_SERVICE_ACCOUNT on $GITHUB_REPO"
fi

if [[ "$SETUP_CURSOR_SA" -eq 1 ]]; then
  cat <<EOF

Cursor Mac Cloud Agent setup:
  Create a key for ${CURSOR_SA_EMAIL}, base64-encode it into Cursor's GCP_SA_KEY_B64 secret:
    gcloud iam service-accounts keys create /tmp/cursor-sa.json --iam-account=${CURSOR_SA_EMAIL} --project=${PROJECT_ID} --billing-project=${PROJECT_ID}
    base64 -i /tmp/cursor-sa.json | tr -d '\\n' | pbcopy && rm -f /tmp/cursor-sa.json
EOF
fi

cat <<EOF

Done! Non-secret GitHub Actions variables for your iOS repos:
  GCP_WORKLOAD_IDENTITY_PROVIDER = ${WIF_PROVIDER}
  GCP_SERVICE_ACCOUNT            = ${SA_EMAIL}

Trigger TestFlight on ${GITHUB_REPO:-billylo1/Robin}:
  gh workflow run testflight.yml -R ${GITHUB_REPO:-billylo1/Robin} --ref main -f whats_new="Fix long-press to fact-check on iOS"
EOF
