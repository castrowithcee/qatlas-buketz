# Running Qatlas One on your own server

This guide takes you from an empty Linux server to a running instance, and through updates, backups and restoring
one. You need no copy of the repository, only a few files of a release.

Qatlas One is in active development and not yet stable. The interface is in German, so this guide names buttons and
pages as they appear there. It is written for versions after 0.1.1.

- [What you need](#what-you-need)
- [Install](#install)
- [Reverse proxy](#reverse-proxy)
- [First start and first admin](#first-start-and-first-admin)
- [Small servers: without the virus scan](#small-servers-without-the-virus-scan)
- [Files in an S3 bucket](#files-in-an-s3-bucket)
- [Notifications on phones](#notifications-on-phones)
- [More API calls at the same time](#more-api-calls-at-the-same-time)
- [Public pages](public-pages-and-domains.md#public-pages)
- [Your own domain for a public teamspace](public-pages-and-domains.md#your-own-domain-for-a-public-teamspace)
- [A second domain for HTML files with scripts](public-pages-and-domains.md#a-second-domain-for-html-files-with-scripts)
- [Back up](backup-and-restore.md#back-up)
- [Update](backup-and-restore.md#update)
- [Restore](backup-and-restore.md#restore)
- [When something does not work](troubleshooting.md)

## What you need

- **A Linux server** with an x86-64 processor. Plan 8 GB of memory, or 4 GB
  [without the virus scan](#small-servers-without-the-virus-scan).
- **Docker** with Compose 2.24 or newer (`docker compose version`), and `curl` and `openssl`.
- **A domain name** that points to the server, and the ports 80 and 443 open to the internet. This guide uses
  `qatlas-one.example.com`: put in your own wherever it appears.
- **A mail account** that may send over SMTP. Without it nobody can sign in, because even the first password is set
  over a link in a mail.

The server has to reach the internet itself: for images, for signatures of the virus scan, for previews of links
(ports 80 and 443), for notifications on phones (port 443) and, only with keys of
[Cloudflare Turnstile](public-pages-and-domains.md#public-pages), for `challenges.cloudflare.com` (port 443). App and worker both send mail, so both
have to reach the mail server.

Once a day Qatlas One asks `api.github.com` (port 443) for its latest release, to tell an instance admin that there is a
newer version. Nothing is sent but the request itself: no version, no identifier, no address of your instance. As with
any request, GitHub sees the internet address of your server. To turn it off, open the settings (“Einstellungen”) under
`/admin` and switch off “Nach neuen Versionen suchen”.

## Install

Look up the newest version among the [tags](https://github.com/castrowithcee/qatlas-one/tags). There is no
`latest`: you always name the version you run. Put it in here without the leading `v`:

```sh
version=0.5.0
```

Create a directory and download the files of this version:

```sh
mkdir -p ~/qatlas-one/scripts ~/qatlas-one/backups
cd ~/qatlas-one
files="https://raw.githubusercontent.com/castrowithcee/qatlas-one/v$version"
curl -fsSL --retry 3 -o compose.yaml "$files/compose.yaml"
curl -fsSL --retry 3 -o .env.example "$files/.env.example"
curl -fsSL --retry 3 -o secrets.env.example "$files/secrets.env.example"
curl -fsSL --retry 3 -o scripts/create-secrets.sh "$files/scripts/create-secrets.sh"
```

Create the configuration and random passwords:

```sh
cp .env.example .env
sh scripts/create-secrets.sh
```

`.env` holds the settings, `secrets.env` everything secret. Keep a copy of both in a safe place outside of the server,
together with `compose.override.yaml`, which [comes next](#reverse-proxy): a backup without its `secrets.env` cannot be used in full.

Open `.env` in an editor and set these values. The others work as they are, the comments there explain them.

```ini
QONE_VERSION=0.5.0
PUBLIC_URL=https://qatlas-one.example.com
SMTP_HOST=mail.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=qatlas-one@example.com
MAIL_FROM=Qatlas One <qatlas-one@example.com>
```

- `PUBLIC_URL` is exactly the address people open in their browser, without a path. Signing in, links in mails and
  pages that several people edit at once depend on it.
- Port 587 goes with `SMTP_SECURE=false`, the connection is encrypted nevertheless if the server offers it. Port 465
  goes with `SMTP_SECURE=true`.

The password of the mail account goes into `secrets.env`, after `SMTP_PASSWORD=`. Put it in single quotes if it has a
`$`, a `#` or a space in it.

If the server has less than 8 GB of memory, [turn off the virus scan](#small-servers-without-the-virus-scan) now.

## Reverse proxy

A reverse proxy in front of Qatlas One provides https and passes the requests on. Set it up as described in
[Reverse proxy](reverse-proxy.md) before you start Qatlas One.

## First start and first admin

Compose reads `secrets.env` only when it is told to. Do this in every new shell before you use a command of this
guide:

```sh
cd ~/qatlas-one
export COMPOSE_ENV_FILES=.env,secrets.env
```

Start Qatlas One. The first start downloads the images and can take several minutes:

```sh
docker compose up -d --wait
```

It is ready when the command ends without an error. The proxy may need another minute for the certificate. Then check
it from outside, and look for `"status":"ok"` and your version in the answer:

```sh
curl https://qatlas-one.example.com/api/health
```

Create your own account, the first admin of the instance:

```sh
docker compose exec app node create-admin.js --email you@example.com --name "Your Name"
```

1. Open the link in the mail you get and choose a password. The link holds for one hour. Run the same command again for
   a new one.
2. Sign in at `https://qatlas-one.example.com`.
3. Open `https://qatlas-one.example.com/admin`. Qatlas One asks you to set up a second factor first: enter your password
   (“Weiter”), add the key to an authenticator app, keep the backup codes in a safe place, and confirm with a code from
   the app (“Bestätigen”). Without it nobody can administer the instance.
4. Still under `/admin`, create a workspace (“Workspace”) and enter your own address as its first owner. It then
   appears in the bar at the top of the app (on a phone under “Mehr”), ready for projects, tasks and pages.

Everybody else joins by invitation. An owner invites people into the workspace, an admin of the instance invites
accounts and creates workspaces. An admin of the instance does not see what is in a workspace without being a
member of it.

## Language

`QONE_DEFAULT_LANGUAGE` in `.env` is the language for people who have chosen none and whose browser asks for none of
the app: `de` (default) or `en`. It takes effect only once the English translation is complete. Until then everyone
without a choice of their own sees German. Each person chooses under “Darstellung” in their account. Your
`compose.yaml` has to pass the variable to the service `app`. If it comes from an earlier version,
[update](backup-and-restore.md#update) it.

## Small servers: without the virus scan

ClamAV checks every uploaded file before others see it. It needs 3 to 4 GB of memory. To run without it, set this in
`.env`:

```ini
VIRUS_SCAN=0
```

Then apply it:

```sh
docker compose up -d --wait
```

New files are visible to others at once then, **without being checked**, and marked as unchecked. If you turn the scan
on again later, they are checked afterwards.

After the first start with the scan it takes a few minutes until the signatures are there. Until then only the person
who uploaded a file sees it.

## Files in an S3 bucket

Files are kept in a Docker volume on the server. To keep them in a bucket of a storage provider instead, set this in
`.env` before the first file is uploaded:

```ini
STORAGE_DRIVER=s3
STORAGE_S3_ENDPOINT=https://s3.example.com
STORAGE_S3_REGION=eu-central-1
STORAGE_S3_BUCKET=qatlas-one
```

The keys go into `secrets.env`, as `STORAGE_S3_ACCESS_KEY_ID` and `STORAGE_S3_SECRET_ACCESS_KEY`. Leave the endpoint
empty for AWS. The region has to be the one the provider names. The bucket has to exist, and nobody but Qatlas One should
have access to it. Apply it with `docker compose up -d --wait`.

Qatlas One does not move files that are already there when you change this. Its backup does not contain the files of a
bucket either: back them up at the storage provider.

## Notifications on phones

`secrets.env` holds a key for them, `VAPID_PRIVATE_KEY`, which `create-secrets.sh` has created. They need https. Each
person turns them on for each device in the settings of the notifications (“Hinweise”). On an iPhone or iPad, Qatlas One has
to be added to the home screen first.

Without the key everything else works, and notifications show in the app only. Do not change it: that ends the
notifications on every device until people turn them on again.

## More API calls at the same time

By default one token may run 50 calls of the API or the MCP endpoint at the same time, and all tokens of an account
together three times as many. A call beyond that waits up to 10 seconds for a free place before it is refused. The
number is set under `/admin` in the settings (“Einstellungen”), with “Grenzen für Anfragen”.

A higher number alone does not make the server faster: all calls with a token share 5 database connections of the app.
A server with enough processor and memory can use more of them. Set this in `.env` and apply it with
`docker compose up -d --wait`:

```ini
QONE_API_DB_CONNECTIONS=20
```

PostgreSQL allows 100 connections unless told otherwise, and the services of Qatlas One need most of them. Up to 10
for the API fits. For more, raise the limit of the database in `compose.override.yaml` by at least twice what you add
above 5:

```yaml
services:
  db:
    command: ["postgres", "-c", "max_connections=200"]
```

Your `compose.yaml` has to pass `QONE_API_DB_CONNECTIONS` to the service `app`. If it comes from an earlier version,
[update](backup-and-restore.md#update) it.
