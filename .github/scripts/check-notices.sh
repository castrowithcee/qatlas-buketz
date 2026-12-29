#!/usr/bin/env bash
# Checks the license notices inside both built images of the running compose stack, that the
# migrations do not run as root and that the app comes without npm.
# Every listing is checked inside the container, so a failing one fails the step.
set -euo pipefail

docker compose exec -T app node - <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const read = (file) => fs.readFileSync(file, "utf8");
const fail = (message) => {
  console.error("::error::app image: " + message);
  process.exitCode = 1;
};

if (!read("/app/LICENSE").includes("GNU AFFERO GENERAL PUBLIC LICENSE")) fail("LICENSE is not the AGPL");
const entries = new Map(
  read("/app/THIRD-PARTY-NOTICES")
    .split(`\n\n${"=".repeat(80)}\n`)
    .map((block) => [block.split("\n")[0], block]),
);

const names = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (file.endsWith("node_modules/next/dist/compiled")) continue;
    if (entry.isDirectory()) walk(file);
    else if (/node_modules\/(@[^/]+\/)?[^/@][^/]*\/package\.json$/.test(file)) {
      const { name, version } = JSON.parse(read(file));
      names.push(`${name} ${version}`);
    }
  }
}
walk("/app");
if (fs.existsSync("/usr/local/lib/node_modules")) fail("npm is still there");
if (!names.some((name) => name.startsWith("next "))) fail("no packages found");

const compiled = "/app/node_modules/next/dist/compiled";
for (const dir of fs.readdirSync(compiled)) {
  const subs = dir.startsWith("@") ? fs.readdirSync(path.join(compiled, dir)).map((sub) => `${dir}/${sub}`) : [dir];
  for (const sub of subs) {
    if (!fs.statSync(path.join(compiled, sub)).isDirectory()) continue;
    if (![...entries.keys()].some((key) => key.startsWith(`next/dist/compiled/${sub} `))) {
      fail(`next/dist/compiled/${sub} is not listed`);
    }
  }
}

const apk = read("/lib/apk/db/installed")
  .split("\n\n")
  .filter((block) => block.trim())
  .map((block) => `${/^P:(.*)$/m.exec(block)[1]} ${/^V:(.*)$/m.exec(block)[1]}`);
if (!apk.length) fail("no apk packages found");

for (const name of [...names, ...apk]) if (!entries.has(name)) fail(`${name} is not listed`);

for (const name of ["react", "next", "pg", "better-auth", "zod", "pdfjs-dist"]) {
  const block = [...entries].find(([key]) => key.startsWith(`${name} `))?.[1];
  if (!block || !/Permission is hereby granted|Apache License/.test(block)) fail(`${name} has no license text`);
}
const og = [...entries].find(([key]) => key.startsWith("next/dist/compiled/@vercel/og "))?.[1];
if (!og?.includes("SIL OPEN FONT LICENSE")) fail("the Geist font has no license text");
JS

docker compose run --rm --no-deps -T --entrypoint bash migrate -s <<'SH'
set -euo pipefail
fail() { echo "::error::migration image: $1"; exit 1; }
[ "$(id -u)" != 0 ] || fail "runs as root"
notices=/flyway/THIRD-PARTY-NOTICES
[ -s "$notices" ] || fail "no THIRD-PARTY-NOTICES"
grep -q "GNU AFFERO GENERAL PUBLIC LICENSE" /flyway/LICENSE || fail "LICENSE is not the AGPL"

apk="$(awk '/^P:/ { name = substr($0, 3) } /^V:/ { print name " " substr($0, 3) }' /lib/apk/db/installed)"
[ -n "$apk" ] || fail "no apk packages found"
while IFS= read -r line; do
  grep -qxF "$line" "$notices" || fail "$line is not listed"
done <<< "$apk"

drivers="$(ls /flyway/drivers)"
[[ "$drivers" =~ ^postgresql-[0-9.]+\.jar$ ]] || fail "drivers other than PostgreSQL: $drivers"
jars="$(find /flyway -name '*.jar')"
[ -n "$jars" ] || fail "no jar files found"
while IFS= read -r jar; do
  name="$(basename "$jar" .jar)"
  if [[ "$name" != flyway-* ]]; then
    grep -qxF "${name%-[0-9]*} ${name##*-}" "$notices" || fail "$name is not listed"
  fi
done <<< "$jars"

eula="$(grep -rlE "Redgate [A-Za-z ]*EULA" /flyway || test $? = 1)"
[ -z "$eula" ] || fail "Redgate EULA in $eula"
SH
