# Public pages and own domains

What visitors without an account can see, and how to serve it under domains of your own. This page belongs to [Running Qatlas One on your own server](self-hosting.md).
Before you use a command here, set up your shell as in [First start](self-hosting.md#first-start-and-first-admin).

## Public pages

Whoever manages a project or another place can make a page public. Everybody with its link can then read it without an
account. An owner of a workspace sees everything that is public under “Öffentliche Freigaben” in the settings, and can
turn it off for the whole workspace. If your proxy asks for a password of its own, visitors of public pages need it
too.

An app over a base can be public as well. Without an account people then read what it shows and send its forms, nothing
else. Every form is protected against bots by a task that the browser solves on its own. That runs on your server alone
and needs no other service, unless an admin of the workspace enters keys of Cloudflare Turnstile under “Schutz vor Bots”
in the settings. The forms and sign-ins of its apps then load a script from `challenges.cloudflare.com` in the browser
of the visitor. For the sign-in of Qatlas One itself an instance admin can do the same under “Schutz der Anmeldung”.
Whenever Cloudflare does not answer, the task of your server takes over. An app takes at most 20 new entries in ten
minutes from one address on the internet and 1,000 a day. Whoever manages the base can change both for each app, and can
also let people change what they sent over a secret link, for 14 days or whatever else is set up to 90. That is off at
first.

These limits need the address of the visitor. If your [reverse proxy](reverse-proxy.md) sets `X-Forwarded-For` wrong,
all visitors count as one, and after 20 entries the forms tell everybody to wait.

## Your own domain for a public teamspace

A public teamspace can also be read under a domain of its own, such as `help.example.org`. On that domain there are
only its public pages: no sign-in, no app and no API.

Whoever manages the teamspace enters the domain in its window “Teilen” and then sets two DNS records at the provider
of the domain:

- The TXT record that the window shows, with its name (`_qatlas-one.help.example.org`) and value. It proves that the
  domain is yours. Leave it there: if it goes missing, the domain is served for seven more days and those who manage
  the teamspace are told.
- An A or AAAA record with the address of your server, or a CNAME to `qatlas-one.example.com`. It brings visitors to the
  server.

Then “Jetzt prüfen”, or wait a few minutes. Your reverse proxy has to get the certificate:

- Pass `Host` on unchanged, and send everything on these domains to `app:3000`. `/collab/` is not needed there.
- Never publish port 3003 of `app`. It is for the proxy in the same network only: `GET /domain?domain=<name>` answers
  200 for a domain that is confirmed, 404 for every other one and 503 when it cannot tell.

Qatlas One remembers every domain that was once confirmed. After the domain is removed or its proof has expired, that name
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

qatlas-one.example.com {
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
      - traefik.http.routers.qatlas-one-help.rule=Host(`help.example.org`)
      - traefik.http.routers.qatlas-one-help.entrypoints=websecure
      - traefik.http.routers.qatlas-one-help.tls.certresolver=letsencrypt
      - traefik.http.routers.qatlas-one-help.service=qatlas-one
```

Apply it with `docker compose up -d --wait`. Remove the router when the domain is removed in Qatlas One.

## A second domain for HTML files with scripts

Qatlas One shows an uploaded HTML file as a page, but without its scripts. With a second domain it can also run them: the
preview then has a button “Ausführen”, and after a click the file runs from that domain. There is nothing else on it, no
page, no sign-in and no API, only the address of a single file that Qatlas One gives out for a minute. Without a second
domain the preview stays without scripts, and nothing else is missing.

It has to be an entirely different domain, such as `html.example.net` next to `qatlas-one.example.com`. A subdomain, another
name below the same domain (`html.example.com`) or another port is refused, because a browser may take both for one
site: the app then does not start, and `docker compose logs app` names the reason. It cannot be the domain of a public
teamspace either.

Point the domain to your server with an A or AAAA record and set it in `.env`:

```ini
HTML_PREVIEW_URL=https://html.example.net
```

Your reverse proxy sends everything on this domain to port 3002 of `app` and passes `Host` on unchanged.

One limit remains. In Firefox, in Safari and in every browser on an iPhone or iPad, a malicious file can send what is in
it, or what somebody types into it, to the internet. Qatlas One cannot prevent that there. The file does not reach the
session or anything else in Qatlas One in any browser.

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
      - traefik.http.routers.qatlas-one.service=qatlas-one
      - traefik.http.routers.qatlas-one-html.rule=Host(`html.example.net`)
      - traefik.http.routers.qatlas-one-html.entrypoints=websecure
      - traefik.http.routers.qatlas-one-html.tls.certresolver=letsencrypt
      - traefik.http.routers.qatlas-one-html.service=qatlas-one-html
      - traefik.http.services.qatlas-one-html.loadbalancer.server.port=3002
```

Apply it with `docker compose up -d --wait`.
