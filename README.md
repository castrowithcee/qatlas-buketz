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

Dienste: `db` (PostgreSQL), `migrate` (Flyway, läuft einmal und beendet sich), `app` und `worker` (gleiches Image, Kommando `node worker.js`, Jobqueue in PostgreSQL). App und Worker starten erst, wenn die Migrationen erfolgreich durch sind; ein weiterer Start wendet nichts erneut an. Die App verbindet sich mit der Rolle `buketz_app` (ohne `SUPERUSER`, ohne `BYPASSRLS`). Die Rollen entstehen beim ersten Start auf leerem Datenvolumen aus dem Skript `db-roles` in `compose.yaml`; ein späterer Passwortwechsel in `.env` wirkt erst nach `ALTER ROLE` bzw. erneutem Ausführen dieses Skripts (siehe dessen Kopf). Mit `docker compose down -v` wird auch das Datenvolumen gelöscht.

### Health und Logs

`GET /api/health` liefert `{"status","db","worker"}` mit HTTP 200, oder 503, wenn die Datenbank nicht antwortet oder der Worker seit mehr als 30 s keinen Heartbeat geschrieben hat (der Worker schreibt alle 10 s; bei sauberem Stopp entfernt er ihn sofort). Der Container-Healthcheck von `app` prüft nur den Prozess (`/`), nicht diesen Endpunkt, damit ein gestoppter Worker die App nicht als ungesund markiert; der Worker prüft seine Datei `/tmp/worker-alive`. Logs sind JSON-Zeilen auf stdout (`time`, `level`, `message`, Felder), ohne Jobinhalte, Passwörter oder Verbindungsstrings; Jobfehler nennen nur Job-ID und Typ.

## Integrationstest

Läuft gegen einen laufenden Compose-Stack mit veröffentlichtem App-Port (Override, Standard `127.0.0.1:27010`) und stoppt/startet dabei den Worker:

```
docker compose up -d --build --wait
npm run test:integration
# anderer Projektname oder Port: BUKETZ_COMPOSE_PROJECT=<name> BUKETZ_TEST_URL=http://127.0.0.1:<port> npm run test:integration
```

## Prüfbefehle

```
npm run lint
npm run typecheck
npm test
npm run build
```

## Lizenz

GNU AGPL 3.0 (nur Version 3), siehe `LICENSE`.
