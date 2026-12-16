#!/bin/sh
# Creates secrets.env from secrets.env.example with a random value for every name.
# SMTP_PASSWORD stays empty, the mail provider sets it. An existing secrets.env is never touched.
set -eu
cd "$(dirname "$0")/.."

if [ -e secrets.env ]; then
  echo "secrets.env exists already, nothing changed" >&2
  exit 1
fi

umask 077
while IFS= read -r line; do
  case "$line" in
    SMTP_PASSWORD=) ;;
    [A-Z]*=)
      value="$(openssl rand -hex 32)"
      line="$line$value"
      ;;
  esac
  printf '%s\n' "$line"
done < secrets.env.example > secrets.env.tmp
mv secrets.env.tmp secrets.env
echo "secrets.env created"
