# Buketz

Projektmanagement-Werkzeug, in dem Menschen und ihre Agenten Aufgaben und Projektwissen gemeinsam führen.

## Voraussetzungen

Node.js 22 (siehe `.nvmrc`) und npm.

## Entwicklung

```
npm ci
npm run dev
```

## Start mit Compose

```
cp .env.example .env                                      # Werte ohne Schutzbedarf
scripts/create-secrets.sh                                # legt secrets.env mit zufälligen Werten an
export COMPOSE_ENV_FILES=.env,secrets.env                # in jeder neuen Shell, Compose lädt sonst nur .env
cp compose.override.example.yaml compose.override.yaml   # lokal: App-Port 127.0.0.1:27010, Netz mail
docker compose up -d --build --wait
docker compose exec app node create-admin.js --email <Adresse>   # erster Instanz-Admin
```

`compose.yaml` ist an jedem Ort gleich und veröffentlicht keinen Port. Werte stehen in `.env`, Secrets nur in `secrets.env`, Abweichendes wie Port oder Proxy-Netz in `compose.override.yaml`. Ohne Secrets startet der Stack nicht: Meldet Compose einen fehlenden Wert aus `secrets.env`, obwohl er dort steht, fehlt `COMPOSE_ENV_FILES` in der Shell. `secrets.env` gehört ins Backup des Hosts.

`PUBLIC_URL` muss die Adresse sein, unter der die App im Browser aufgerufen wird; Cookies, Mail-Links und die Origin-Prüfung hängen daran. Lokal ist das `http://127.0.0.1:27010` aus `.env.example`, zugleich die Standardadresse des Integrationstests; eine vorhandene `.env` mit anderer Adresse vor dem Integrationstest angleichen.

Dienste: `db` (PostgreSQL), `migrate` (Flyway, läuft einmal und beendet sich), `app` und `worker` (gleiches Image, Kommando `node worker.js`, Jobqueue in PostgreSQL). App und Worker starten erst, wenn die Migrationen erfolgreich durch sind; ein weiterer Start wendet nichts erneut an. Die App verbindet sich mit der Rolle `buketz_app` (ohne `SUPERUSER`, ohne `BYPASSRLS`). Die Rollen entstehen beim ersten Start auf leerem Datenvolumen aus dem Skript `db-roles` in `compose.yaml`; ein späterer Passwortwechsel in `secrets.env` wirkt erst nach `ALTER ROLE` bzw. erneutem Ausführen dieses Skripts (siehe dessen Kopf). Mit `docker compose down -v` wird auch das Datenvolumen gelöscht. Mit der Ortsdatei läuft die lokale Entwicklung als eigenes Compose-Projekt `buketz-dev`, getrennt von Stacks, die `compose.yaml` als Projekt `buketz` betreiben; `down -v` löscht dann nur das Volumen von `buketz-dev`.

### Migrationen

Eine neue Migration heißt `db/migrations/V<YYYYMMDDHHMM>__<name>.sql`, mit dem UTC-Zeitpunkt ihrer Erstellung (`date -u +%Y%m%d%H%M`) und einem Namen aus Kleinbuchstaben, Ziffern und `_`. Bestehende Migrationen werden nie umbenannt.

`npm test` weist falsche Namen, doppelte Versionen und jede neue Migration ab, deren Version nicht über allen Migrationen des letzten Release-Tags liegt. Der Test braucht die Tags im lokalen Klon (`git fetch --tags`). Liegt eine Migration nach einem Release darunter, bekommt sie vor dem Merge einen neuen Zeitpunkt.

Die Ortsdatei für die Entwicklung erlaubt Flyway, später einsortierte Migrationen nachzuholen (`FLYWAY_OUT_OF_ORDER`), weil parallele Branches nicht in der Reihenfolge ihrer Zeitpunkte zusammenkommen. `compose.yaml` bleibt streng.

### Health und Logs

`GET /api/health` liefert `{"status","db","worker","version"}` (`version` aus `APP_VERSION`, im Release-Image die Version des Tags, sonst `dev`) mit HTTP 200, oder 503, wenn die Datenbank nicht antwortet oder der Worker seit mehr als 30 s keinen Heartbeat geschrieben hat (der Worker schreibt alle 10 s; bei sauberem Stopp entfernt er ihn sofort). Der Container-Healthcheck von `app` prüft nur den Prozess (öffentliche Seite `/anmelden`), nicht diesen Endpunkt, damit ein gestoppter Worker die App nicht als ungesund markiert; der Worker prüft seine Datei `/tmp/worker-alive`. Logs sind JSON-Zeilen auf stdout (`time`, `level`, `message`, Felder), ohne Jobinhalte, Passwörter oder Verbindungsstrings; Jobfehler nennen nur Job-ID und Typ.

### Sicherung und Wiederherstellung

```
docker compose run --rm backup              # schreibt buketz-<Version>-<UTC-Zeitpunkt>.dump nach BACKUP_PATH
docker compose up -d --wait db              # neues System: nur die Datenbank, noch keine Migrationen
docker compose run --rm restore <Datei>     # Dateiname aus BACKUP_PATH, ohne Pfad
docker compose up -d --wait                 # danach wie gewohnt, neuere Migrationen laufen nach
```

Die Sicherung ist ein konsistenter `pg_dump` der ganzen Datenbank samt Flyway-Historie und läuft im Betrieb. `BACKUP_PATH` steht in `.env` (Standard `./backups`). Beide Befehle nutzen das Migrations-Image und die Rolle `buketz_migrator`.

Die Wiederherstellung läuft ganz oder gar nicht und überschreibt nie etwas. Sie verweigert, wenn die Datenbank nicht leer ist, auch nach bereits gelaufenen Migrationen, oder wenn die Sicherung aus einer neueren Version stammt oder Migrationen enthält, die das Image nicht kennt. Die Version liest sie aus dem Dateinamen, Dateien deshalb nicht umbenennen.

Secrets sind nicht enthalten. Das neue System braucht dasselbe `BETTER_AUTH_SECRET` aus `secrets.env`, sonst sind die verschlüsselten TOTP-Geheimnisse und die Sitzungen unbrauchbar. Datenbankpasswörter dürfen neu sein. Die Datei enthält alle Inhalte sowie Passwort- und Token-Hashes und gehört an einen geschützten Ort.

## Anmeldung und Zugriff

Better Auth mit Sitzungen in PostgreSQL (Tabellen `auth_*` aus den Migrationen; die Laufzeitrolle legt keine an). Konten entstehen nur über den Bootstrap-Befehl oder per Einladung; der Registrierungsendpunkt ist abgeschaltet.

- **Erster Instanz-Admin:** `create-admin.js` legt das Konto ohne Passwort an und schickt eine Mail mit einem einmaligen Link, über den der Admin sein Passwort festlegt. Das Passwort läuft so nie über Shell, Prozessliste oder Terminal. Gibt es schon einen Instanz-Admin, bricht der Befehl ab; hat dieser noch kein Passwort, schickt ein erneuter Aufruf mit seiner Adresse nur einen neuen Link.
- **Einladen:** Ein Instanz-Admin mit bestätigtem TOTP lädt unter `/admin` per E-Mail ein. Die Mail enthält einen Link `PUBLIC_URL/einladung/<token>`, der sieben Tage und einmal gilt; über ihn legt die eingeladene Person ihr Passwort fest und meldet sich danach an. Eine neue Einladung an dieselbe Adresse macht den älteren Link ungültig. Hat die Adresse schon ein Konto mit Passwort, sagt das die Administration und lädt nicht ein; ein Konto ohne Passwort wird bei der Annahme vervollständigt, nie doppelt angelegt. Ungültige, abgelaufene und benutzte Links weist die Seite gleich ab. Schlägt der Mailversand fehl, meldet die Administration das und verwirft die Einladung.
- **Workspaces:** Ein Instanz-Admin mit bestätigtem TOTP legt unter `/admin` einen Workspace an und bestimmt ein bestehendes Konto (per E-Mail) als ersten Admin; ein unbekanntes Konto muss er zuerst einladen. Ein Konto sieht auf der Startseite nur Workspaces, in denen es Mitglied ist. Der Instanz-Admin sieht in der Verwaltungsliste von fremden Workspaces nur Name und Admins. Die Trennung setzt zusätzlich Row Level Security in der Datenbank durch.
- **Rechte:** Rechte sind ein fester Katalog im Code (`src/lib/permissions/catalog.ts`), Rollen bündeln sie in der Datenbank (`app.role_permission`). Jede Prüfung fragt ein Recht über `hasWorkspacePermission` bzw. `app.has_workspace_permission`, nie einen Rollennamen. Die vorgegebenen Workspace-Rollen: Admin hat alle Rechte, Mitglied `projects.create`, Gast keines.
- **Mitglieder:** Wer in einem Workspace das Recht `members.manage` und ein bestätigtes TOTP hat, verwaltet unter `/workspaces/<id>/mitglieder` die Mitglieder (die Startseite verlinkt die Seite nur dann): hinzufügen, Rolle ändern, entfernen. Ein bestehendes Konto (mit oder ohne Passwort) wird sofort Mitglied und bekommt eine Mail. Eine unbekannte Adresse erhält eine Einladung mit Workspace und Rolle (sieben Tage, einmal gültig, je Adresse und Workspace eine offene); die Mitgliedschaft entsteht bei der Annahme. Legt eine Annahme das Konto an, werden alle weiteren offenen, nicht abgelaufenen Workspace-Einladungen derselben Adresse zugleich zu Mitgliedschaften. Die letzte Person mit `members.manage` kann weder entfernt noch herabgestuft werden, auch nicht bei gleichzeitigen Anfragen (Sperre je Workspace). Ein entferntes Konto sieht den Workspace sofort nicht mehr.
- **Projekte:** Jedes Workspace-Mitglied mit `projects.create` legt unter `/workspaces/<id>/projekte` (Link „Projekte“ auf der Startseite) ein Projekt an und wird dessen Verwalter. Ein Projekt und seine Mitgliedschaften sehen nur Projektmitglieder, die zugleich Mitglied des Workspace sind. Ein Workspace-Admin oder Instanz-Admin ohne Projektmitgliedschaft sieht nichts, auch nicht per ID. Die vier vorgegebenen Projektrollen (Verwalter, Bearbeiter, Kommentator, Leser) liegen wie die Workspace-Rollen in `app.role` (Spalte `level`) und enthalten jeweils die Rechte der schwächeren (`project.manage`, `project.edit` und `project.history`, `project.comment`, `project.view`). Auf der Projektseite verwaltet, wer `project.manage` hat, die Projektmitglieder: Nur Mitglieder des Workspace lassen sich hinzufügen (die Datenbank erzwingt es). Vor der Bestätigung steht, wer Zugriff erhält, Gäste sind als extern gekennzeichnet und bekommen Kommentator vorgeschlagen. Rolle ändern und Entfernen gehen ebenso, auch Umbenennen und Archivieren, beides gegen die angezeigte Version: Hat jemand das Projekt inzwischen geändert, wird nichts überschrieben. Der letzte Inhaber von `project.manage` kann weder entfernt noch herabgestuft werden, auch nicht bei gleichzeitigen Anfragen (Sperre je Projekt). Endet die Mitgliedschaft im Workspace, endet auch die im Projekt.
- **Zwei-Faktor:** Die Administration verlangt ein eingerichtetes und bestätigtes TOTP und leitet sonst zu `/konto/zwei-faktor`. Ein Instanz-Admin kann es nicht abschalten. Beim Einschalten enden alle älteren Sitzungen des Kontos; gemerkte Geräte gibt es nicht. Ein TOTP-Code gilt je Konto genau einmal, bei der Anmeldung wie beim Einrichten: die App merkt sich den Zeitschritt des zuletzt angenommenen Codes (`auth_two_factor.last_used_step`) und nimmt nur einen größeren an, atomar per bedingtem `UPDATE`, auch bei gleichzeitigen Anfragen. Better Auth (geprüft bis 1.7.26) verhindert die Wiederverwendung nicht selbst.
- **Schutz:** Der Proxy (`src/proxy.ts`) prüft jede Anfrage außer Anmeldung, Passwort-Reset, `/einladung/*`, `/api/auth/*`, `/api/health`, `/api/v1/*` und Build-Assets gegen die Sitzung in der Datenbank: Seiten leiten zur Anmeldung, andere API-Routen antworten 401. `/api/v1/*` öffnet der Proxy nur, weil dort jeder Handler über `apiRoute` (`src/lib/api/route.ts`) selbst authentifiziert (Bearer-Token oder Sitzung, 401 im Fehlerformat). Seiten und Fachoperationen prüfen zusätzlich selbst (`src/lib/auth/page.ts`, `src/lib/auth/access.ts`). Sitzungsabhängige Antworten und alles unter `/einladung/` tragen `Cache-Control: no-store`, Letzteres auch `Referrer-Policy: no-referrer`.
- **CSRF:** Schreibende Aufrufe an `/api/auth/*` mit Cookie müssen den `Origin` von `PUBLIC_URL` tragen, sonst 403. Cookies sind `HttpOnly`, `SameSite=Lax` und bei `https` `Secure`. Server Actions prüfen `Origin` gegen den Host selbst (Next.js); eigene Route-Handler mit Cookie-Schreibzugriff müssen den Origin ebenso prüfen. Die Annahme einer Einladung (`POST /einladung/annehmen`) verlangt ihn ebenfalls.
- **Rate Limiting:** Anmeldung, Reset-Anforderung, Reset und Annahme einer Einladung sind je Client-IP und Pfad begrenzt, gezählt in der Datenbank (gilt über mehrere App-Prozesse). Die IP kommt aus `X-Forwarded-For`, nur wenn der Kopf genau einen Eintrag hat; sonst teilen sich die Anfragen einen Zähler. Die App gehört deshalb hinter einen Proxy, der den Kopf selbst setzt. Zusätzlich zählt `/sign-in/email` je Konto über alle Adressen hinweg: höchstens 15 Versuche in 900 s, gezählt unter einem SHA-256-Hash der normalisierten Adresse (`src/lib/auth/account-limit.ts`). Es zählt jeder Versuch, auch gegen unbekannte Adressen, und die Antwort ist dieselbe wie bei der Grenze je IP. Wer die Adresse kennt, kann die Passwort-Anmeldung dieses Kontos damit für das Fenster blockieren, der Passwort-Reset bleibt unberührt.
- Passwort-Reset-Links gelten eine Stunde und einmal; ein Reset beendet alle Sitzungen des Kontos. Reset- und Einladungstokens werden nur gehasht gespeichert und nie geloggt.

## API und Tokens

Die versionierte REST-API liegt unter `/api/v1/`, ihre Beschreibung (OpenAPI 3.1, aus denselben Schemas wie die Eingabeprüfung) unter `GET /api/v1/openapi.json`.

**Token erzeugen:** Angemeldet unter `/konto/tokens` (Link „API-Tokens“ auf der Startseite) einen Namen eingeben, bei Bedarf „Nur lesen“ und einzelne Workspaces oder Projekte wählen und „Token erzeugen“. Das Token (`bkt_…`) erscheint genau einmal, die App speichert nur Hash und die ersten Zeichen. Dort lassen sich Tokens auch auflisten (mit letzter Nutzung) und widerrufen, ein Widerruf wirkt beim nächsten Aufruf. Tokens, Konten, Mitgliedschaften und Rollen verwaltet nur ein angemeldeter Mensch, nie ein Token. Ein Token hat nie mehr Rechte als sein Konto. Eine Beschränkung ist nach dem Erzeugen unveränderlich: Was außerhalb liegt, verhält sich wie nicht vorhanden, und ein Lese-Token erhält bei jedem schreibenden Aufruf 403 `token_read_only`. `GET /api/v1/me` zeigt sie unter `token`.

**Erster Aufruf:**

```
curl -H "Authorization: Bearer bkt_..." https://<PUBLIC_URL>/api/v1/me
curl -H "Authorization: Bearer bkt_..." "https://<PUBLIC_URL>/api/v1/workspaces?limit=10&fields=id,name,canManageMembers"
```

- **Listen:** `limit` (1 bis 100, Standard 25), `cursor` (undurchsichtig, aus `nextCursor` der Vorseite) und `fields` (kommagetrennt; ohne Angabe nur die Kernfelder, unbekanntes Feld ergibt 400 mit `field`). `format=toon` oder `Accept: text/toon` liefert dieselben Daten kompakter als TOON, Fehler bleiben JSON.
- **Fehler:** `{"error":{"code","message","field","next"}}` für 400, 401, 403, 404, 409, 410, 413, 422 und 429. Jede Antwort trägt `Cache-Control: no-store`.
- **Änderungen verfolgen:** `GET /api/v1/workspaces/{workspaceId}/changes` liefert ohne `after` nur einen Cursor. Danach die Daten laden und mit `after=<nextCursor>` alle Änderungen seit diesem Stand abrufen, auch Löschungen und den Verlust des eigenen Zugriffs. Nach 30 Tagen ohne Abruf antwortet der Endpunkt mit 410 `cursor_expired`, dann neu beginnen.
- **Schreiben:** Jeder schreibende Aufruf verlangt den Header `Idempotency-Key` (je beabsichtigter Änderung neu, bei Wiederholung gleich), sonst 400 `idempotency_key_required`. Dieselbe Anfrage mit demselben Schlüssel bekommt 24 Stunden lang dieselbe Antwort, auch eine Ablehnung, ohne erneute Ausführung. Eine andere Anfrage mit dem Schlüssel ergibt 422 `idempotency_key_reused`. 5xx, 401 und 429 werden nicht gespeichert.
- **Version:** Änderbare Objekte tragen `version`. Ändern und Löschen verlangen die Version, auf der sie beruhen, als `version` im Body oder als `If-Match`. Ist sie veraltet, antwortet die API 409 `version_conflict` mit `currentVersion`.
- **Grenze:** 120 Anfragen je 60 s und Token (bei Cookie je Konto), danach 429 mit `Retry-After` in Sekunden. Gezählt über `src/lib/rate-limit`.
- **Neue Endpunkte:** Handler unter `src/app/api/v1/` bestehen nur aus `apiRoute(...)`, Methode, Parameter, Body und Antworten stehen zuerst in der Datei des Bereichs unter `src/lib/api/endpoints/`. Job-Handler liegen ebenso je Bereich unter `src/worker/handlers/`.

## Integrationstest

Läuft gegen einen laufenden Compose-Stack (lokal das Projekt `buketz-dev` aus der Ortsdatei) mit veröffentlichtem App-Port (Override, Standard `127.0.0.1:27010`) und stoppt/startet dabei den Worker. Der Anmeldetest braucht einen Stack ohne Instanz-Admin, `PUBLIC_URL` gleich der Testadresse und Mailpit als SMTP-Server (`BUKETZ_MAILPIT_URL`, Standard `http://mailpit.localhost:27000`); seine Testkonten, Einladungen, Mails und die Rate-Limit-Zähler räumt er danach ab.

```
export COMPOSE_ENV_FILES=.env,secrets.env
docker compose up -d --build --wait
npm run test:integration
# anderer Projektname oder Port: BUKETZ_COMPOSE_PROJECT=<name> BUKETZ_TEST_URL=http://127.0.0.1:<port> npm run test:integration
```

## Prüfbefehle

Lokal laufen nur die schnellen Prüfungen:

```
npm run lint
npm run typecheck
npm test
npm run build
```

Die Integrationstests laufen im Pull Request.

## CI und Release

- `.github/workflows/pr-checks.yml` (Check `checks`) läuft bei jedem Pull Request auf `main` und ist Pflicht vor dem Merge: Lint, Typecheck, Unit-Tests, Build von App, Worker und CLI, danach die Integrationstests gegen einen Compose-Stack aus `compose.yaml` und `compose.ci.yaml` (veröffentlichter App-Port, Mailpit als zusätzlicher Dienst, Werte aus `.env.example`, zufällige Secrets).
- `.github/workflows/final-check.yml` (Check `final-check`) führt dieselben Prüfungen am Stand von `main` aus und startet nur von Hand. Ein Commit mit grünem `final-check` wird nicht erneut geprüft. Beide nutzen `.github/actions/full-check`.
- `.github/workflows/release.yml` startet nur von Hand, mit `version` (`v<semver>`, gleich der `version` in `package.json`), `commit` (leer: neuester Commit von `main` mit grünem `final-check`) und `dry_run` (Standard an). Der Lauf verweigert mit benanntem Grund, wenn der Commit nicht auf `main` liegt, `final-check` für ihn nicht grün ist, die Version nicht passt oder Tag oder Image schon existieren. Danach setzt er den Tag und baut `ghcr.io/castrowithcee/qatlas-buketz:<version>` (App und Worker, mit `APP_VERSION`) und `ghcr.io/castrowithcee/qatlas-buketz-migrate:<version>` (Flyway mit den Migrationen). Die Digests stehen in der Zusammenfassung des Laufs. Es gibt kein `latest`, Betrieb pinnt die Version über `BUKETZ_VERSION`.
- Ablauf: `version` in `package.json` per Pull Request erhöhen, `final-check` auf `main` starten, Release als Probelauf starten, dann ohne `dry_run`. Einen Tag nie von Hand setzen. Bricht der Bau nach dem Tag ab, im selben Lauf „Re-run failed jobs“ wählen.
- Die Pakete bleiben privat (Sichtbarkeit nie auf öffentlich stellen), der Lauf nutzt nur `GITHUB_TOKEN`.

## Lizenz

Proprietär, alle Rechte vorbehalten. Nutzung, Vervielfältigung und Weitergabe nur mit schriftlicher Erlaubnis des Rechteinhabers, siehe `LICENSE`.
