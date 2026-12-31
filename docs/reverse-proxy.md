# Reverse proxy

How to set up the reverse proxy in front of Qatlas One, in the directory `~/qatlas-one` of your installation. This page belongs to [Running Qatlas One on your own server](self-hosting.md).

`compose.yaml` opens no port. A reverse proxy in front of Qatlas One takes care of the certificate for https and passes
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
  shares the same limits, against guessing passwords and in [public forms](public-pages-and-domains.md#public-pages).
- Pass answers on at once instead of collecting them, or changes of others show up late.
- Keep connections open that are silent for 60 seconds, and allow requests as large as your largest file (100 MiB).

</details>

## Caddy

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
qatlas-one.example.com {
	handle /collab/* {
		reverse_proxy collab:3001
	}
	handle {
		reverse_proxy app:3000
	}
}
```

## Traefik

`compose.override.yaml`, with your own address for messages about the certificate:

```yaml
services:
  traefik:
    image: traefik:v3.8.3
    restart: unless-stopped
    command:
      - --providers.docker=true
      - --providers.docker.exposedbydefault=false
      - --providers.docker.network=qatlas-one_default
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
      - traefik.http.routers.qatlas-one.rule=Host(`qatlas-one.example.com`)
      - traefik.http.routers.qatlas-one.entrypoints=websecure
      - traefik.http.routers.qatlas-one.tls.certresolver=letsencrypt
      - traefik.http.services.qatlas-one.loadbalancer.server.port=3000

  collab:
    labels:
      - traefik.enable=true
      - traefik.http.routers.qatlas-one-collab.rule=Host(`qatlas-one.example.com`) && PathPrefix(`/collab/`)
      - traefik.http.routers.qatlas-one-collab.entrypoints=websecure
      - traefik.http.routers.qatlas-one-collab.tls.certresolver=letsencrypt
      - traefik.http.services.qatlas-one-collab.loadbalancer.server.port=3001

volumes:
  letsencrypt:
```

If a Traefik runs on the server already, leave out the service `traefik` and its volume, and use the names of your
entry point and certificate resolver. Put `app` and `collab` into its network as well and name that network on both
with the label `traefik.docker.network`. They have to stay in the networks they are in, for `app` that is `default`
and `scan`, for `collab` it is `default`.
