# Buketz

Mobile-first Projektmanagement-PWA mit benutzerdefinierten Feldern, Projektdateien und Projektchat.

## Voraussetzungen

Node.js 22 (siehe `.nvmrc`) und npm.

## Entwicklung

```
npm ci
npm run dev
```

## Start mit Compose

```
cp .env.example .env
cp compose.override.example.yaml compose.override.yaml   # lokal: App-Port 127.0.0.1:27010, Netz mail
docker compose up -d --build --wait
```

Dienste: `db` (PostgreSQL), `migrate` (Flyway, läuft einmal und beendet sich) und `app`. Die App startet erst, wenn die Migrationen erfolgreich durch sind; ein weiterer Start wendet nichts erneut an. Die App verbindet sich mit der Rolle `buketz_app` (ohne `SUPERUSER`, ohne `BYPASSRLS`). Die Rollen entstehen beim ersten Start auf leerem Datenvolumen aus dem Skript `db-roles` in `compose.yaml`; ein späterer Passwortwechsel in `.env` wirkt erst nach `ALTER ROLE` bzw. erneutem Ausführen dieses Skripts (siehe dessen Kopf). Mit `docker compose down -v` wird auch das Datenvolumen gelöscht.

## Prüfbefehle

```
npm run lint
npm run typecheck
npm test
npm run build
```

## Lizenz

GNU AGPL 3.0 (nur Version 3), siehe `LICENSE`.
