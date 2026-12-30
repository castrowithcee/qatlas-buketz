#!/usr/bin/env bash
# Writes the configuration of the compose stack of the tests and hands it to the following steps.
set -euo pipefail

cp .env.example .env
scripts/create-secrets.sh
# Credentials of the S3 test server, new in every job.
s3_id="$(openssl rand -hex 16)"
s3_secret="$(openssl rand -hex 32)"
echo "::add-mask::$s3_secret"
# Push services and calendars are reached with https only, so the servers of the tests get a certificate
# of their own, which worker and fetcher trust. Also new in every job.
tls="$(mktemp -d)"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
  -subj /CN=webhook-receiver -addext subjectAltName=DNS:webhook-receiver,DNS:linkvorschau-site \
  -keyout "$tls/key.pem" -out "$tls/cert.pem" 2> /dev/null
# The site does not run as root.
chmod 644 "$tls/cert.pem" "$tls/key.pem"
# Shell variables win over .env in compose, so PUBLIC_URL matches the published test port
# (the origin check compares against it) without editing the template.
{
  echo "CI_S3_ACCESS_KEY_ID=$s3_id"
  echo "CI_S3_SECRET_ACCESS_KEY=$s3_secret"
  echo "CI_S3_BUCKET=qatlas-one-ci"
  echo "CI_S3_PORT=7070"
  echo "CI_TLS_PATH=$tls"
  echo "COMPOSE_ENV_FILES=.env,secrets.env"
  echo "COMPOSE_FILE=compose.yaml:compose.ci.yaml"
  echo "CI_APP_PORT=3000"
  echo "CI_MAILPIT_PORT=8025"
  echo "PUBLIC_URL=http://127.0.0.1:3000"
  # Another host for a browser, on the same runner.
  echo "CI_HTML_PREVIEW_PORT=3002"
  echo "HTML_PREVIEW_URL=http://localhost:3002"
  echo "QATLAS_ONE_TEST_URL=http://127.0.0.1:3000"
  echo "QATLAS_ONE_MAILPIT_URL=http://127.0.0.1:8025"
} >> "$GITHUB_ENV"
