#!/usr/bin/env bash
# Bootstrap gitignored iOS config, Firebase plist, and (on macOS) Apple signing
# credentials inside a Cursor Mac Cloud Agent (or other non-OIDC cloud VM).
#
# Prerequisites:
#   - `gcloud` CLI installed
#   - `GCP_SA_KEY_B64` env var set to base64-encoded GCP service account JSON
#     (or `GOOGLE_APPLICATION_CREDENTIALS` pointing to the JSON file)
#
# Usage:
#   ./scripts/bootstrap-cursor-cloud-ios.sh [--project robin-evergreen] [--app robin] [--no-signing] [--require-secrets]

set -euo pipefail

PROJECT_ID="robin-evergreen"
APP_SLUG="robin"
PLIST_PATH="ios/Robin/GoogleService-Info.plist"
XCCONFIG_PATH="ios/Config.xcconfig"
WITH_SIGNING=1
REQUIRE_SECRETS=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --app) APP_SLUG="$2"; shift 2 ;;
    --plist) PLIST_PATH="$2"; shift 2 ;;
    --xcconfig) XCCONFIG_PATH="$2"; shift 2 ;;
    --no-signing) WITH_SIGNING=0; shift ;;
    --require-secrets) REQUIRE_SECRETS=1; shift ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${GCP_SA_KEY_B64:-}" && -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]]; then
  msg="GCP_SA_KEY_B64 / GOOGLE_APPLICATION_CREDENTIALS not set; skipping cloud secret bootstrap."
  if [[ "$REQUIRE_SECRETS" -eq 1 ]]; then
    echo "Error: $msg" >&2
    exit 1
  fi
  echo "Warning: $msg" >&2
  exit 0
fi

command -v gcloud >/dev/null 2>&1 || { echo "Error: gcloud CLI is required." >&2; exit 1; }

TMP_DIR="$(mktemp -d)"
TMP_SA_KEY=""
TMP_CLOUDSDK_DIR="${TMP_DIR}/gcloud"
mkdir -p "$TMP_CLOUDSDK_DIR"

cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

if [[ -n "${GCP_SA_KEY_B64:-}" ]]; then
  TMP_SA_KEY="${TMP_DIR}/gcp-sa.json"
  # macOS `base64 -D` vs GNU `base64 -d` / `--decode`
  if printf '%s' "$GCP_SA_KEY_B64" | tr -d '\r\n' | base64 --decode > "$TMP_SA_KEY" 2>/dev/null; then
    :
  else
    printf '%s' "$GCP_SA_KEY_B64" | tr -d '\r\n' | base64 -D > "$TMP_SA_KEY"
  fi
  chmod 600 "$TMP_SA_KEY"
else
  TMP_SA_KEY="${GOOGLE_APPLICATION_CREDENTIALS}"
  if [[ ! -f "$TMP_SA_KEY" ]]; then
    echo "Error: GOOGLE_APPLICATION_CREDENTIALS file not found: $TMP_SA_KEY" >&2
    exit 1
  fi
fi

export CLOUDSDK_CONFIG="$TMP_CLOUDSDK_DIR"
gcloud auth activate-service-account --key-file="$TMP_SA_KEY" --quiet >/dev/null 2>&1

fetch_secret_to_file() {
  local secret_name="$1"
  local dest_path="$2"
  local required="${3:-true}"
  mkdir -p "$(dirname "$dest_path")"
  if gcloud secrets versions access latest \
      --secret="$secret_name" \
      --project="$PROJECT_ID" > "${dest_path}.tmp" 2>/dev/null; then
    mv "${dest_path}.tmp" "$dest_path"
    chmod 600 "$dest_path"
    echo "  ✓ Wrote $dest_path (from $secret_name)"
    return 0
  fi
  rm -f "${dest_path}.tmp"
  if [[ "$required" != "true" ]]; then
    return 0
  fi
  echo "Error: failed to read GCP secret '$secret_name' in project '$PROJECT_ID'." >&2
  return 1
}

fetch_secret_value() {
  local secret_name="$1"
  local required="${2:-true}"
  local val=""
  if val="$(gcloud secrets versions access latest --secret="$secret_name" --project="$PROJECT_ID" 2>/dev/null)"; then
    printf '%s' "$val"
    return 0
  fi
  if [[ "$required" != "true" ]]; then
    return 0
  fi
  echo "Error: failed to read GCP secret '$secret_name' in project '$PROJECT_ID'." >&2
  return 1
}

echo "==> Fetching per-app iOS config from GCP Secret Manager ($PROJECT_ID)..."
fetch_secret_to_file "${APP_SLUG}-ios-google-service-info-plist" "$PLIST_PATH" true
fetch_secret_to_file "${APP_SLUG}-ios-config-xcconfig" "$XCCONFIG_PATH" false

if [[ "$WITH_SIGNING" -eq 1 ]]; then
  echo "==> Fetching App Store Connect & signing secrets..."

  if [[ "$(uname -s)" == "Darwin" ]]; then
    DIST_P12_PATH="${TMP_DIR}/dist-cert.p12"
    fetch_secret_to_file "ios-dist-cert-p12" "$DIST_P12_PATH" true
    CERT_PASSWORD="$(fetch_secret_value "ios-dist-cert-password" true | tr -d '\r\n')"

    KEYCHAIN_PATH="${HOME}/Library/Keychains/cursor-ios-signing.keychain-db"
    KEYCHAIN_PASS_FILE="${TMP_DIR}/keychain-pass.txt"
    openssl rand -base64 32 > "$KEYCHAIN_PASS_FILE"
    KEYCHAIN_PASS="$(tr -d '\r\n' < "$KEYCHAIN_PASS_FILE")"

    if [[ -f "$KEYCHAIN_PATH" ]]; then
      security delete-keychain "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
    fi
    security create-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH"
    security set-keychain-settings -lut 3600 "$KEYCHAIN_PATH"
    security unlock-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH"
    security import "$DIST_P12_PATH" \
      -P "$CERT_PASSWORD" \
      -A -t cert -f pkcs12 \
      -k "$KEYCHAIN_PATH"
    security set-key-partition-list \
      -S apple-tool:,apple:,codesign: \
      -s -k "$KEYCHAIN_PASS" "$KEYCHAIN_PATH" >/dev/null

    # Prepend signing keychain while keeping existing user keychains (e.g. login.keychain-db)
    EXISTING_KEYCHAINS=()
    while IFS= read -r kc; do
      kc="${kc#"${kc%%[![:space:]]*}"}"
      kc="${kc%\"}"
      kc="${kc#\"}"
      [[ -n "$kc" && "$kc" != "$KEYCHAIN_PATH" ]] && EXISTING_KEYCHAINS+=("$kc")
    done < <(security list-keychains -d user)
    security list-keychains -d user -s "$KEYCHAIN_PATH" "${EXISTING_KEYCHAINS[@]}"

    echo "  ✓ Imported Apple Distribution cert into $KEYCHAIN_PATH"
    security find-identity -v -p codesigning "$KEYCHAIN_PATH"
  else
    echo "  ℹ Non-macOS host detected; skipping Keychain .p12 import."
  fi

  ASC_KEY_ID="$(fetch_secret_value "ios-asc-key-id" true | tr -d '\r\n')"
  ASC_ISSUER_ID="$(fetch_secret_value "ios-asc-issuer-id" true | tr -d '\r\n')"
  ASC_KEY_B64="$(fetch_secret_value "ios-asc-key-p8" true | base64 | tr -d '\r\n')"
  SENTRY_TOKEN="$(fetch_secret_value "sentry-auth-token" false | tr -d '\r\n' || true)"

  {
    echo "APP_STORE_CONNECT_KEY_ID=\"${ASC_KEY_ID}\""
    echo "APP_STORE_CONNECT_ISSUER_ID=\"${ASC_ISSUER_ID}\""
    echo "APP_STORE_CONNECT_KEY_CONTENT=\"${ASC_KEY_B64}\""
    echo "APP_STORE_CONNECT_KEY_IS_BASE64=\"true\""
    if [[ -n "$SENTRY_TOKEN" ]]; then
      echo "SENTRY_AUTH_TOKEN=\"${SENTRY_TOKEN}\""
    fi
  } > fastlane/.env
  chmod 600 fastlane/.env
  echo "  ✓ Wrote fastlane/.env (App Store Connect API key)"
fi

echo "==> Done. Ready for xcodebuild / fastlane."
