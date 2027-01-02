# Glossary and translation

Fixed terms of the app. Use the same word for the same thing in every text.

| German                 | English             |
| ---------------------- | ------------------- |
| Aufgabe                | Task                |
| Meine Aufgaben         | My tasks            |
| Wissen                 | Knowledge           |
| Seite, Unterseite      | Page, Subpage       |
| Papierkorb             | Trash               |
| Zurückholen            | Restore             |
| Löschen                | Delete              |
| Archivieren            | Archive             |
| Projekt                | Project             |
| Teamspace              | Teamspace           |
| Workspace              | Workspace           |
| Base, Tabelle          | Base, Table         |
| Board                  | Board               |
| Datei, Ordner          | File, Folder        |
| Persönlicher Bereich   | Personal area       |
| Hinweise               | Notifications       |
| Beobachten             | Watch               |
| Stummschalten          | Mute                |
| Einstellungen          | Settings            |
| Darstellung            | Appearance          |
| Anweisungen            | Instructions        |
| Vorlage                | Template            |
| Freigabe, Teilen       | Share               |
| Öffentlicher Link      | Public link         |
| Personen, Mitglieder   | People, Members     |
| Gruppe, Rolle, Zugriff | Group, Role, Access |
| Protokoll              | Log                 |
| Workflow, Schritt      | Workflow, Step      |
| Auslöser, Ausgang      | Trigger, Outlet     |
| Anmelden, Abmelden     | Sign in, Sign out   |
| Konto                  | Account             |
| Instanz                | Instance            |

## Moving a folder

The texts of the app live in `messages/<language>/<area>.json`, formats of dates, numbers and sorting in `formats.ts`.
Lint refuses fixed text and fixed formats everywhere in `src/`, except for what `not-translated.json` lists.

1. Remove the entry from `not-translated.json`, or replace a folder by the files in it that are not done.
2. Run `npm run lint` and move every reported text into the German and the English file of its area. Use
   `useTranslations` in components and `getTranslations` on the server.
3. Use ICU messages for plurals and inserted values, with the same names in every language.

The list only becomes shorter: a test compares it with the list of the target branch. English is complete, and offered as
such, once it is empty. A reasoned exception is `// eslint-disable-next-line qatlas/translated-text -- <reason>`.

## Adding a text area

Add `messages/<language>/<area>.json` for every language, its name to `MESSAGE_AREAS` in `messages.ts` and its type to
`app-config.d.ts`. A page hands the browser only the areas it shows, as `frame-messages.tsx` does.

## Adding a language

Add an entry to `LOCALES` in `locales.ts` and a folder `messages/<code>/` with a file per area. Then give it a tag and
its first day of the week in `formats.ts`.
