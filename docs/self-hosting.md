# Running Buketz on your own server

This guide takes you from an empty Linux server to a running instance, and through updates, backups and restoring
one. You need no copy of the repository, only a few files of a release.

Buketz is in active development and not yet stable. The interface is in German, so this guide names buttons and
pages as they appear there. It is written for versions after 0.1.1.

- [What you need](#what-you-need)
- [Install](#install)
- [Reverse proxy](#reverse-proxy)
- [First start and first admin](#first-start-and-first-admin)
- [Small servers: without the virus scan](#small-servers-without-the-virus-scan)
- [Files in an S3 bucket](#files-in-an-s3-bucket)
- [Notifications on phones](#notifications-on-phones)
- [Public pages](#public-pages)
- [Your own domain for a public teamspace](#your-own-domain-for-a-public-teamspace)
- [A second domain for HTML files with scripts](#a-second-domain-for-html-files-with-scripts)
- [Back up](#back-up)
- [Update](#update)
- [Restore](#restore)
- [When something does not work](#when-something-does-not-work)

## What you need

- **A Linux server** with an x86-64 processor. Plan 8 GB of memory, or 4 GB
  [without the virus scan](#small-servers-without-the-virus-scan).
- **Docker** with Compose 2.24 or newer (`docker compose version`), and `curl` and `openssl`.
- **A domain name** that points to the server, and the ports 80 and 443 open to the internet. This guide uses
  `buketz.example.com`: put in your own wherever it appears.
- **A mail account** that may send over SMTP. Without it nobody can sign in, because even the first password is set
  over a link in a mail.

The server has to reach the internet itself: for images, for signatures of the virus scan, for previews of links
(ports 80 and 443), for notifications on phones (port 443) and, only with keys of
[Cloudflare Turnstile](#public-pages), for `challenges.cloudflare.com` (port 443). App and worker both send mail, so both
have to reach the mail server.

Once a day Buketz asks `api.github.com` (port 443) for its latest release, to tell an instance admin that there is a
newer version. Nothing is sent but the request itself: no version, no identifier, no address of your instance. As with
any request, GitHub sees the internet address of your server. To turn it off, open the settings (“Einstellungen”) under
`/admin` and switch off “Nach neuen Versionen suchen”.

## Install

Look up the newest version among the [tags](https://github.com/castrowithcee/qatlas-buketz/tags). There is no
`latest`: you always name the version you run. Put it in here without the leading `v`:

```sh
version=0.3.0
```

Create a directory and download the files of this version:

```sh
mkdir -p ~/buketz/scripts ~/buketz/backups
cd ~/buketz
files="https://raw.githubusercontent.com/castrowithcee/qatlas-buketz/v$version"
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
together with `compose.override.yaml`, which comes next: a backup without its `secrets.env` cannot be used in full.

Open `.env` in an editor and set these values. The others work as they are, the comments there explain them.

```ini
BUKETZ_VERSION=0.3.0
PUBLIC_URL=https://buketz.example.com
SMTP_HOST=mail.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=buketz@example.com
MAIL_FROM=Buketz <buketz@example.com>
```

- `PUBLIC_URL` is exactly the address people open in their browser, without a path. Signing in, links in mails and
  pages that several people edit at once depend on it.
- Port 587 goes with `SMTP_SECURE=false`, the connection is encrypted nevertheless if the server offers it. Port 465
  goes with `SMTP_SECURE=true`.

The password of the mail account goes into `secrets.env`, after `SMTP_PASSWORD=`. Put it in single quotes if it has a
`$`, a `#` or a space in it.

If the server has less than 8 GB of memory, [turn off the virus scan](#small-servers-without-the-virus-scan) now.

## Reverse proxy

`compose.yaml` opens no port. A reverse proxy in front of Buketz takes care of the certificate for https and passes
the requests on:

| Path         | Goes to  | Port |
| ------------ | -------- | ---- |
| `/collab/*`  | `collab` | 3001 |
| all the rest | `app`    | 3000 |

Both examples below do all of that. They go into the file `compose.override.yaml` in the same directory, which
Compose reads by itself. Choose one of them.

<details>
<summary>What a proxy you set up yourself has to do</summary>

- Leave the paths as they are, also below `/collab/`, and allow the upgrade to a WebSocket there. Without it pages can
  be read, but not edited in the browser.
- Pass `Host`, `Origin` and `Cookie` on unchanged.
- Set `X-Forwarded-For` itself to the address of the visitor, and drop what the visitor sent. Otherwise everybody
  shares the same limits, against guessing passwords and in [public forms](#public-pages).
- Pass answers on at once instead of collecting them, or changes of others show up late.
- Keep connections open that are silent for 60 seconds, and allow requests as large as your largest file (100 MiB).

</details>

### Caddy

`compose.override.yaml`:

```yaml
services:
  caddy:
    image: caddy:2.11.9-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data

volumes:
  caddy-data:
```

`Caddyfile`, next to it:

```caddyfile
buketz.example.com {
	handle /collab/* {
		reverse_proxy collab:3001
	}
	handle {
		reverse_proxy app:3000
	}
}
```

### Traefik

`compose.override.yaml`, with your own address for messages about the certificate:

```yaml
services:
  traefik:
    image: traefik:v3.8.3
    restart: unless-stopped
    command:
      - --providers.docker=true
      - --providers.docker.exposedbydefault=false
      - --providers.docker.network=buketz_default
      - --entrypoints.web.address=:80
      - --entrypoints.web.http.redirections.entrypoint.to=websecure
      - --entrypoints.websecure.address=:443
      # Time for a large file over a slow connection. The default is one minute.
      - --entrypoints.websecure.transport.respondingtimeouts.readtimeout=30m
      - --certificatesresolvers.letsencrypt.acme.tlschallenge=true
      - --certificatesresolvers.letsencrypt.acme.email=admin@example.com
      - --certificatesresolvers.letsencrypt.acme.storage=/letsencrypt/acme.json
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - letsencrypt:/letsencrypt

  app:
    labels:
      - traefik.enable=true
      - traefik.http.routers.buketz.rule=Host(`buketz.example.com`)
      - traefik.http.routers.buketz.entrypoints=websecure
      - traefik.http.routers.buketz.tls.certresolver=letsencrypt
      - traefik.http.services.buketz.loadbalancer.server.port=3000

  collab:
    labels:
      - traefik.enable=true
      - traefik.http.routers.buketz-collab.rule=Host(`buketz.example.com`) && PathPrefix(`/collab/`)
      - traefik.http.routers.buketz-collab.entrypoints=websecure
      - traefik.http.routers.buketz-collab.tls.certresolver=letsencrypt
      - traefik.http.services.buketz-collab.loadbalancer.server.port=3001

volumes:
  letsencrypt:
```

If a Traefik runs on the server already, leave out the service `traefik` and its volume, and use the names of your
entry point and certificate resolver. Put `app` and `collab` into its network as well and name that network on both
with the label `traefik.docker.network`. They have to stay in the networks they are in, for `app` that is `default`
and `scan`, for `collab` it is `default`.

## First start and first admin

Compose reads `secrets.env` only when it is told to. Do this in every new shell before you use a command of this
guide:

```sh
cd ~/buketz
export COMPOSE_ENV_FILES=.env,secrets.env
```

Start Buketz. The first start downloads the images and can take several minutes:

```sh
docker compose up -d --wait
```

It is ready when the command ends without an error. The proxy may need another minute for the certificate. Then check
it from outside, and look for `"status":"ok"` and your version in the answer:

```sh
curl https://buketz.example.com/api/health
```

Create your own account, the first admin of the instance:

```sh
docker compose exec app node create-admin.js --email you@example.com --name "Your Name"
```

1. Open the link in the mail you get and choose a password. The link holds for one hour. Run the same command again for
   a new one.
2. Sign in at `https://buketz.example.com`.
3. Open `https://buketz.example.com/admin`. Buketz asks you to set up a second factor first: enter your password
   (“Weiter”), add the key to an authenticator app, keep the backup codes in a safe place, and confirm with a code from
   the app (“Bestätigen”). Without it nobody can administer the instance.
4. Still under `/admin`, create a workspace (“Workspace”) and enter your own address as its first owner. It then
   appears in the sidebar of the app, ready for projects, tasks and pages.

Everybody else joins by invitation. An owner invites people into the workspace, an admin of the instance invites
accounts and creates workspaces. An admin of the instance does not see what is in a workspace without being a
member of it.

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
STORAGE_S3_BUCKET=buketz
```

The keys go into `secrets.env`, as `STORAGE_S3_ACCESS_KEY_ID` and `STORAGE_S3_SECRET_ACCESS_KEY`. Leave the endpoint
empty for AWS. The region has to be the one the provider names. The bucket has to exist, and nobody but Buketz should
have access to it. Apply it with `docker compose up -d --wait`.

Buketz does not move files that are already there when you change this. Its backup does not contain the files of a
bucket either: back them up at the storage provider.

## Notifications on phones

`secrets.env` holds a key for them, `VAPID_PRIVATE_KEY`, which `create-secrets.sh` has created. They need https. Each
person turns them on for each device in the settings of the notifications (“Hinweise”). On an iPhone or iPad, Buketz has
to be added to the home screen first.

Without the key everything else works, and notifications show in the app only. Do not change it: that ends the
notifications on every device until people turn them on again.

## Public pages

Whoever manages a project or another place can make a page public. Everybody with its link can then read it without an
account. An owner of a workspace sees everything that is public under “Öffentliche Freigaben” in the settings, and can
turn it off for the whole workspace. If your proxy asks for a password of its own, visitors of public pages need it
too.

An app over a base can be public as well. Without an account people then read what it shows and send its forms, nothing
else. Every form is protected against bots by a task that the browser solves on its own. That runs on your server alone
and needs no other service, unless an admin of the workspace enters keys of Cloudflare Turnstile under “Schutz vor Bots”
in the settings. The forms and sign-ins of its apps then load a script from `challenges.cloudflare.com` in the browser
of the visitor. For the sign-in of Buketz itself an instance admin can do the same under “Schutz der Anmeldung”.
Whenever Cloudflare does not answer, the task of your server takes over. An app takes at most 20 new entries in ten
minutes from one address on the internet and 1,000 a day. Whoever manages the base can change both for each app, and can
also let people change what they sent over a secret link, for 14 days or whatever else is set up to 90. That is off at
first.

These limits need the address of the visitor. If your [reverse proxy](#reverse-proxy) sets `X-Forwarded-For` wrong,
all visitors count as one, and after 20 entries the forms tell everybody to wait.

## Your own domain for a public teamspace

A public teamspace can also be read under a domain of its own, such as `help.example.org`. On that domain there are
only its public pages: no sign-in, no app and no API.

Whoever manages the teamspace enters the domain in its window “Teilen” and then sets two DNS records at the provider
of the domain:

- The TXT record that the window shows, with its name (`_buketz.help.example.org`) and value. It proves that the
  domain is yours. Leave it there: if it goes missing, the domain is served for seven more days and those who manage
  the teamspace are told.
- An A or AAAA record with the address of your server, or a CNAME to `buketz.example.com`. It brings visitors to the
  server.

Then “Jetzt prüfen”, or wait a few minutes. Your reverse proxy has to get the certificate:

- Pass `Host` on unchanged, and send everything on these domains to `app:3000`. `/collab/` is not needed there.
- Never publish port 3003 of `app`. It is for the proxy in the same network only: `GET /domain?domain=<name>` answers
  200 for a domain that is confirmed, 404 for every other one and 503 when it cannot tell.

Buketz remembers every domain that was once confirmed. After the domain is removed or its proof has expired, that name
gets 404 for good and never shows the app. Every other name that leads to the server is as before.

### Caddy

Caddy asks `app` before it gets a certificate, so a new domain needs no change of the proxy. Add the global options at
the top and the block `https://` below the block of the instance:

```caddyfile
{
	on_demand_tls {
		ask http://app:3003/domain
	}
}

buketz.example.com {
	handle /collab/* {
		reverse_proxy collab:3001
	}
	handle {
		reverse_proxy app:3000
	}
}

https:// {
	tls {
		on_demand
	}
	reverse_proxy app:3000
}
```

Apply it with `docker compose restart caddy`. Keep `ask`: without it anybody could make your server request
certificates for any name.

### Traefik

Traefik cannot ask before it gets a certificate, so every domain needs a router of its own. Add it after the domain is
confirmed, with these labels on `app` next to the ones it has, and a name of its own for each domain:

```yaml
services:
  app:
    labels:
      - traefik.http.routers.buketz-help.rule=Host(`help.example.org`)
      - traefik.http.routers.buketz-help.entrypoints=websecure
      - traefik.http.routers.buketz-help.tls.certresolver=letsencrypt
      - traefik.http.routers.buketz-help.service=buketz
```

Apply it with `docker compose up -d --wait`. Remove the router when the domain is removed in Buketz.

## A second domain for HTML files with scripts

Buketz shows an uploaded HTML file as a page, but without its scripts. With a second domain it can also run them: the
preview then has a button “Ausführen”, and after a click the file runs from that domain. There is nothing else on it, no
page, no sign-in and no API, only the address of a single file that Buketz gives out for a minute. Without a second
domain the preview stays without scripts, and nothing else is missing.

It has to be an entirely different domain, such as `html.example.net` next to `buketz.example.com`. A subdomain, another
name below the same domain (`html.example.com`) or another port is refused, because a browser may take both for one
site: the app then does not start, and `docker compose logs app` names the reason. It cannot be the domain of a public
teamspace either.

Point the domain to your server with an A or AAAA record and set it in `.env`:

```ini
HTML_PREVIEW_URL=https://html.example.net
```

Your reverse proxy sends everything on this domain to port 3002 of `app` and passes `Host` on unchanged.

One limit remains. In Firefox, in Safari and in every browser on an iPhone or iPad, a malicious file can send what is in
it, or what somebody types into it, to the internet. Buketz cannot prevent that there. The file does not reach the
session or anything else in Buketz in any browser.

### Caddy

Add a block of its own to the `Caddyfile`, also if Caddy gets certificates for the domains of teamspaces on demand:

```caddyfile
html.example.net {
	reverse_proxy app:3002
}
```

Apply it with `docker compose up -d --wait` and then `docker compose restart caddy`.

### Traefik

Add these labels to `app`, next to the ones it has. The first one is needed because `app` now has two services:

```yaml
services:
  app:
    labels:
      - traefik.http.routers.buketz.service=buketz
      - traefik.http.routers.buketz-html.rule=Host(`html.example.net`)
      - traefik.http.routers.buketz-html.entrypoints=websecure
      - traefik.http.routers.buketz-html.tls.certresolver=letsencrypt
      - traefik.http.routers.buketz-html.service=buketz-html
      - traefik.http.services.buketz-html.loadbalancer.server.port=3002
```

Apply it with `docker compose up -d --wait`.

## Back up

This writes the database and all files to `backups/`, while Buketz keeps running:

```sh
docker compose run --rm backup
```

You get two files with the same name, one ending in `.dump` and, as soon as there are uploaded files, one ending in
`.files.tar`. Keep both together, do not rename them, and copy them to another machine. They belong to `root`, so
copying them takes `sudo`. They hold everything your people have written.

For a backup every night, add this line with `crontab -e`:

```crontab
0 3 * * * cd ~/buketz && COMPOSE_ENV_FILES=.env,secrets.env docker compose run --rm backup
```

It deletes no old backups.

The overview (“Übersicht”) under `/admin` shows when the last backup was made, and warns when there is none or when it
is older than 7 days. If you back up the server in another way, say so under `/admin` in the settings
(“Einstellungen”): the overview then calls the backup external and does not warn. With files in an S3 bucket it reminds
you that they are not part of the backup.

## Update

The overview (“Übersicht”) under `/admin` says when a newer version is available and what is new in it. Buketz learns
that by asking GitHub once a day, see [What you need](#what-you-need), also for how to turn it off. It does not update
itself.

Read what has changed first, then make a [backup](#back-up). Name the new version and download its files:

```sh
version=0.3.1
files="https://raw.githubusercontent.com/castrowithcee/qatlas-buketz/v$version"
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

Copy each of them over with its comment, which says whether it needs a value. Then set `BUKETZ_VERSION` in `.env` to
the new version and start it:

```sh
docker compose up -d --wait
```

Before the new version starts, it changes the database by itself where needed. Your data stays, and you may skip
versions. Buketz is not reachable for a moment, and pages that are open connect again on their own.

There is no way back with the changed database: an older version does not start on it reliably. To go back,
[restore](#restore) the backup you made before, with `compose.yaml` and `BUKETZ_VERSION` of the version it was made
with.

## Restore

A backup goes into an empty instance of the same version or a newer one. Nothing is ever overwritten.

**On a new server**, [install](#install) Buketz up to the reverse proxy, but do not start it. Name the version your
old server had, or a newer one. Instead of creating new secrets, take `.env`, `secrets.env` and
`compose.override.yaml` from the old server, with the `Caddyfile` if you use Caddy, and check that `BUKETZ_VERSION` in
`.env` is the version you downloaded. Copy both files of the backup into `backups/`.

**On the same server**, stop Buketz and delete its data first. This cannot be undone, so make sure that the
backup is there:

```sh
cd ~/buketz
export COMPOSE_ENV_FILES=.env,secrets.env
docker compose down
docker volume rm buketz_db-data buketz_files
```

Then start only the database, restore, and start the rest. Put in the name of your backup:

```sh
cd ~/buketz
export COMPOSE_ENV_FILES=.env,secrets.env
docker compose up -d --wait db
docker compose run --rm restore buketz-0.3.0-20270101T020000Z.dump
docker compose up -d --wait
```

If the command refuses, it names the reason and has written nothing. After a restore, the overview of the instance shows
the backup that was made before the restored one, or none, until you make the next one.

`BETTER_AUTH_SECRET` in `secrets.env` has to be the one from the time of the backup. With another one, second factors
and webhooks do not work any more. The other passwords may be new.

## When something does not work

The overview (“Übersicht”) under `/admin` shows an admin of the instance the state of the database, the file storage,
the virus scan, mail, background jobs, the other services and the last backup, each with a next step when something is
wrong. It also shows how much each workspace stores.

If you cannot open it, look at what is running and at the messages of a service:

```sh
docker compose ps -a
docker compose logs --tail 50 app
```

- **`POSTGRES_PASSWORD missing in secrets.env`, although it is there.** Compose does not read the file. Run
  `export COMPOSE_ENV_FILES=.env,secrets.env` in this shell.
- **`lstat …/db: no such file or directory` on start.** The image of this version could not be downloaded, so Compose
  tries to build it. Check `BUKETZ_VERSION` in `.env` and the connection of the server.
- **`failed to bind host port` on start.** Another program uses the port 80 or 443, mostly a web server of the system.
  Stop it (`sudo ss -ltnp` shows it), or let it pass the requests on as the [reverse proxy](#reverse-proxy).
- **The browser warns about the certificate.** The proxy got none. The domain has to point to this server, and the
  ports 80 and 443 have to be reachable from the internet. Look at `docker compose logs caddy` or
  `docker compose logs traefik`.
- **No mail arrives, or `create-admin.js` reports `Mailversand fehlgeschlagen`.** Check `SMTP_*` in `.env` and
  `SMTP_PASSWORD` in `secrets.env`, apply them with `docker compose up -d --wait`, and run the command again. Many
  providers of servers block the ports for mail until you ask for them.
- **Your own domain shows no page or no certificate.** The window “Teilen” has to say that the domain is connected,
  the public sharing of the workspace has to be on, and the domain has to point to this server with ports 80 and 443
  open. Caddy needs `ask` and the block `https://`, Traefik a router for the domain. See
  [your own domain](#your-own-domain-for-a-public-teamspace) and the log of the proxy.
- **Signing in or saving fails with an error, although the password is right.** `PUBLIC_URL` is not the address in
  your browser. It has to match exactly, with `https`.
- **Pages can be read, but the editor does not connect.** The path `/collab/` does not reach the service `collab` on
  port 3001, or the proxy does not allow WebSockets there.
- **Files stay hidden from others.** The virus scan has no signatures yet, or not enough memory. See
  `docker compose logs clamav`, or [turn it off](#small-servers-without-the-virus-scan).
- **`/api/health` answers with 503.** The database or the worker does not run. See `docker compose logs db` and
  `docker compose logs worker`.
- **The service `migrate` ends with an error, and nothing else starts.** See `docker compose logs migrate` for the
  reason and [report it](https://github.com/castrowithcee/qatlas-buketz/issues). To go on working, [restore](#restore)
  your last backup with the version you had.
