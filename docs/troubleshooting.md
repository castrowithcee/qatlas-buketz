# When something does not work

Where to look when Qatlas One does not behave as expected, and what helps with common problems. This page belongs to [Running Qatlas One on your own server](self-hosting.md).
Before you use a command here, set up your shell as in [First start](self-hosting.md#first-start-and-first-admin).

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
  tries to build it. Check `QATLAS_ONE_VERSION` in `.env` and the connection of the server.
- **`failed to bind host port` on start.** Another program uses the port 80 or 443, mostly a web server of the system.
  Stop it (`sudo ss -ltnp` shows it), or let it pass the requests on as the [reverse proxy](reverse-proxy.md).
- **The browser warns about the certificate.** The proxy got none. The domain has to point to this server, and the
  ports 80 and 443 have to be reachable from the internet. Look at `docker compose logs caddy` or
  `docker compose logs traefik`.
- **No mail arrives, or `create-admin.js` reports `Mailversand fehlgeschlagen`.** Check `SMTP_*` in `.env` and
  `SMTP_PASSWORD` in `secrets.env`, apply them with `docker compose up -d --wait`, and run the command again. Many
  providers of servers block the ports for mail until you ask for them.
- **Your own domain shows no page or no certificate.** The window “Teilen” has to say that the domain is connected,
  the public sharing of the workspace has to be on, and the domain has to point to this server with ports 80 and 443
  open. Caddy needs `ask` and the block `https://`, Traefik a router for the domain. See
  [your own domain](public-pages-and-domains.md#your-own-domain-for-a-public-teamspace) and the log of the proxy.
- **Signing in or saving fails with an error, although the password is right.** `PUBLIC_URL` is not the address in
  your browser. It has to match exactly, with `https`.
- **Pages can be read, but the editor does not connect.** The path `/collab/` does not reach the service `collab` on
  port 3001, or the proxy does not allow WebSockets there.
- **Files stay hidden from others.** The virus scan has no signatures yet, or not enough memory. See
  `docker compose logs clamav`, or [turn it off](self-hosting.md#small-servers-without-the-virus-scan).
- **`/api/health` answers with 503.** The database or the worker does not run. See `docker compose logs db` and
  `docker compose logs worker`.
- **The service `migrate` ends with an error, and nothing else starts.** See `docker compose logs migrate` for the
  reason and [report it](https://github.com/castrowithcee/qatlas-one/issues). To go on working, [restore](backup-and-restore.md#restore)
  your last backup with the version you had.
