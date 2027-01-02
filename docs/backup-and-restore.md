# Back up, update and restore

How to save your data, move to a newer version and get a backup back. This page belongs to [Running Qatlas One on your own server](self-hosting.md).
Before you use a command here, set up your shell as in [First start](self-hosting.md#first-start-and-first-admin).

## Back up

This writes the database and all files to `backups/`, while Qatlas One keeps running:

```sh
docker compose run --rm backup
```

You get two files with the same name, one ending in `.dump` and, as soon as there are uploaded files, one ending in
`.files.tar`. Keep both together, do not rename them, and copy them to another machine. They belong to `root`, so
copying them takes `sudo`. They hold everything your people have written.

For a backup every night, add this line with `crontab -e`:

```crontab
0 3 * * * cd ~/qatlas-one && COMPOSE_ENV_FILES=.env,secrets.env docker compose run --rm backup
```

It deletes no old backups.

The overview (“Übersicht”) under `/admin` shows when the last backup was made, and warns when there is none or when it
is older than 7 days. If you back up the server in another way, say so under `/admin` in the settings
(“Einstellungen”): the overview then calls the backup external and does not warn. With files in an S3 bucket it reminds
you that they are not part of the backup.

## Update

The overview (“Übersicht”) under `/admin` says when a newer version is available and what is new in it. Qatlas One learns
that by asking GitHub once a day, see [What you need](self-hosting.md#what-you-need), also for how to turn it off. It does not update
itself.

Read what has changed first, then make a [backup](#back-up). Name the new version and download its files:

```sh
version=0.4.2
files="https://raw.githubusercontent.com/castrowithcee/qatlas-one/v$version"
curl -fsSL --retry 3 -o compose.yaml "$files/compose.yaml"
curl -fsSL --retry 3 -o .env.example "$files/.env.example"
curl -fsSL --retry 3 -o secrets.env.example "$files/secrets.env.example"
```

Your own changes are in other files, so nothing of yours is lost. See whether there are settings you do not have yet:

```sh
for file in .env secrets.env; do
  grep -o '^[A-Z_0-9]*=' "$file.example" | while read -r name; do
    grep -q "^$name" "$file" || echo "$file: $name is new"
  done
done
```

Copy each of them over with its comment, which says whether it needs a value.

**From 0.4.0 or older**, when Qatlas One was still called Buketz, change two lines in `.env` before you start the new
version. Your directory can keep its name:

- Rename `BUKETZ_VERSION` to `QONE_VERSION` instead of copying that line over. It may stand there only once.
- Add `COMPOSE_PROJECT_NAME=buketz`. Without it Docker looks for your data under the new name and starts empty. Nothing is
  lost then: stop it, add the line and start it again.

The names of the volumes in the commands below then start with `buketz_` instead of `qatlas-one_`. `POSTGRES_DB` stays as it is. Everybody
signs in once more. Exports, backups and TXT records from before keep working.

Then set `QONE_VERSION` in `.env` to the new version and start it:

```sh
docker compose up -d --wait
```

Before the new version starts, it changes the database by itself where needed. Your data stays, and you may skip
versions. Qatlas One is not reachable for a moment, and pages that are open connect again on their own.

There is no way back with the changed database: an older version does not start on it reliably. To go back,
[restore](#restore) the backup you made before, with `compose.yaml` and `QONE_VERSION` of the version it was made
with. For 0.4.0 or older the line is called `BUKETZ_VERSION` again.

## Restore

A backup goes into an empty instance of the same version or a newer one. Nothing is ever overwritten.

**On a new server**, [install](self-hosting.md#install) Qatlas One up to the [reverse proxy](reverse-proxy.md), but do not start it. Name the version your
old server had, or a newer one. Instead of creating new secrets, take `.env`, `secrets.env` and
`compose.override.yaml` from the old server, with the `Caddyfile` if you use Caddy, and check that `QONE_VERSION` in
`.env` is the version you downloaded. If the old server ran 0.4.0 or older, change `.env` as described under
[Update](#update). Copy both files of the backup into `backups/`.

**On the same server**, stop Qatlas One and delete its data first. This cannot be undone, so make sure that the
backup is there:

```sh
cd ~/qatlas-one
export COMPOSE_ENV_FILES=.env,secrets.env
docker compose down
docker volume rm qatlas-one_db-data qatlas-one_files
```

Then start only the database, restore, and start the rest. Put in the name of your backup:

```sh
cd ~/qatlas-one
export COMPOSE_ENV_FILES=.env,secrets.env
docker compose up -d --wait db
docker compose run --rm restore qatlas-one-0.5.0-20270101T020000Z.dump
docker compose up -d --wait
```

If the command refuses, it names the reason and has written nothing. After a restore, the overview of the instance shows
the backup that was made before the restored one, or none, until you make the next one.

`BETTER_AUTH_SECRET` in `secrets.env` has to be the one from the time of the backup. With another one, second factors
and webhooks do not work any more. The other passwords may be new.
