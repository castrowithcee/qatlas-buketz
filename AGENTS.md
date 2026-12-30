# Qatlas One (App)

Projektmanagement-Werkzeug, in dem Menschen und ihre Agenten Aufgaben und Projektwissen gemeinsam führen. Next.js (App Router), React, TypeScript strict, Tailwind. Open Source unter der AGPL-3.0 (`LICENSE`).

## Ordnerschnitt

- `src/app/`: UI-Routen und später API-Routen. Enthalten keine Fachlogik, nur Aufrufe der Fachoperationen.
- `src/lib/<bereich>/`: je Fachbereich ein Modul mit den Fachoperationen. UI und API nutzen dieselben Operationen.
- `src/lib/db/`: einzige Datenzugriffsschicht. Fachmodule greifen nur über sie auf die Datenbank zu; Clients nie direkt.
- `db/migrations/`: Datenbankmigrationen. Neue heißen `V<YYYYMMDDHHMM>__<name>.sql` mit UTC-Zeitpunkt der Erstellung (`date -u +%Y%m%d%H%M`), der Name aus Kleinbuchstaben, Ziffern und `_`. Bestehende werden nie umbenannt. `npm test` weist falsche Namen, doppelte Versionen und neue Migrationen ab, deren Version nicht über allen des letzten Release-Tags liegt, und braucht dafür die Tags (`git fetch --tags`).
- `src/worker/`: Einstieg des Hintergrund-Workers.
- `src/preview/`: Server der zweiten Domain (`HTML_PREVIEW_URL`) im App-Prozess, liefert nur HTML-Dateien mit Skripten.
- `src/collab/`: Einstieg des Dienstes, der Verbindungen zu offenen Seiten, Boards und Aufgabenbeschreibungen hält. Liest und schreibt nur über `src/lib/pages/`, `src/lib/boards/` und `src/lib/tasks/`.
- `src/reader/`: isolierter Dienst, der Text aus fremden Dateien liest. App und Worker importieren nur seinen Client `src/lib/reader/`, nie eine Lesebibliothek.
- `src/fetcher/`: isolierter Dienst, der fremde Seiten für Linkvorschauen abruft und bei GitHub nach neuen Versionen fragt. Nur der Worker spricht mit ihm, über den Client in `src/lib/link-previews/`.
- `src/cli/`: Betriebsbefehle, wie der Worker per esbuild gebündelt und im Image ausführbar (`node create-admin.js`).
- `src/proxy.ts`: erste Zugriffsschranke für alle Routen außer `/api/v1`; öffentliche Pfade stehen in `src/lib/auth/routes.ts`, alles andere braucht eine Sitzung. Unter `/a/<Adresse>` zeigt sie ohne Sitzung an derselben Stelle eine öffentliche App (`src/app/app-oeffentlich/`) oder die Anmeldung der App (`src/app/app-anmeldung/`), Manifest, Symbole und Anmeldebild der App sind ohne Sitzung abrufbar. Was eine öffentliche App nachlädt, liegt unter `/app-daten/` und kennt keine Sitzung. Unter `/api/v1` authentifiziert jeder Handler selbst über `apiRoute` (`src/lib/api/route.ts`). Auch `/mcp` meldet selbst an (`src/lib/mcp/route.ts`), und seine Werkzeuge handeln nur über `/api/v1`: Zugangsregeln gehören deshalb in `apiRoute` oder die Fachoperation. Vorher trennt sie nach Host: Unter jedem Namen, der einmal als eigene Domain eines öffentlichen Teamspace bestätigt war, gibt es nur, was `readDomainPath` in `src/lib/auth/routes.ts` nennt, ausgeliefert über `src/app/eigene-domain/`. Die Uploads, die am `matcher` vorbeigehen, prüfen den Host in `apiRoute` mit `readRequestDomain`. Noch davor gibt es unter der zweiten Domain (`HTML_PREVIEW_URL`) hier und in `apiRoute` gar nichts.
- `src/domain-check/`: kleiner Server der App auf Port 3003, den ein Reverse Proxy vor einem Zertifikat fragt. Wird nie veröffentlicht.
- Tests liegen neben dem Code (`*.test.ts`) oder in `tests/`, Browsertests mit Playwright in `tests/browser/` (`*.spec.ts`).

## Prüfbefehle

Lokal, vor jedem Commit und jedem Push: `npm run lint` (ESLint und Prettier-Prüfung), `npm run typecheck` und die betroffenen Testdateien einzeln mit `npx vitest run <datei>`. Formatieren: `npm run format`.

`npm test`, `npm run build`, Integrationstests und der volle Browsertest laufen nur im Pull Request im Check `checks`, ohne den nichts auf `main` landet. Last- und Dauerprüfungen laufen nie lokal.

Bei Bedarf laufen lokal einzelne Browsertests gegen einen eigenen Stack: `QONE_TEST_URL=<PUBLIC_URL> QONE_COMPOSE_PROJECT=<name> npm run test:browser -- --project=chromium <datei>`. Auf einem Rechner läuft nur ein Stack zugleich, danach wird er abgeräumt.

Versionen entstehen nur über den Workflow `Release`, nie über einen Tag von Hand.

## Konventionen

- Eine `README.md` entsteht oder ändert sich nur auf Anforderung oder mit Bestätigung des Inhabers, nie nebenbei mit einer anderen Änderung.
- Jede Datei in `docs/` behandelt einen Gegenstand und hat höchstens 2.000 Wörter, die `README.md` höchstens 300. `npm test` prüft die Länge.
- Die App hieß bis 0.4.0 Buketz. Den alten Namen tragen für immer nur Rollen, Kanäle und Einstellungen der Datenbank (`buketz_…`, `buketz.…`), weil bestehende Migrationen sie nennen, und die Ablage ungesendeter Eingaben im Browser. Auch das Präfix `bkt_` der Tokens bleibt. Alte Exporte, Erwähnungen, DNS-Einträge und Sicherungen liest `src/lib/former-name.ts` samt den Stellen, die darauf verweisen. Neues trägt ihn nie.
- Code-Kommentare englisch und nur für ein nicht offensichtliches Warum.
- Node 22 (`.nvmrc`), Abhängigkeiten exakt festgelegt.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
