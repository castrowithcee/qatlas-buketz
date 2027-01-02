import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import measured from "./integration-seconds.json" with { type: "json" };

/**
 * Chooses the integration and browser tests of a pull request by the files it changes. Whatever is not known here
 * leads to more tests: a file without a rule runs every test, a test without an area runs every time.
 *
 * Usage: node tests/select-tests.ts [<base commit>]   (without one it selects everything)
 * Out:   GITHUB_OUTPUT: integration, browser (file arguments, empty for every file),
 *        integration-parts, browser-parts (JSON lists for the matrix)
 *
 * Runs without installed packages.
 */

const INTEGRATION = "tests/integration";
const BROWSER = "tests/browser";

/** The tests of each area, by the name of the file without its ending. */
const AREAS = {
  tasks:
    /^(aufgaben?|task|status|milestone|agentenarbeit|felder|field-scope|field-trash|gantt|kataloge|meine-aufgaben|tabelle|ziehen|ansichten|zusammenarbeit|projekt-angaben|oberflaeche-(ansichten|anzeige|aufgabe\w*|beziehungen|fassungen|feldkatalog|kommentare|liste|meilensteine|papierkorb|pflichtfelder|projektfelder|tabelle|unteraufgaben|verantwortliche-gruppe)|kurz-id|verlauf|export-json-aufgaben|protokoll-kataloge|suche-filter|projekte-gantt)(-|$)/,
  bases: /(^|-)(bases?|formeln?|formel-editor|werte-aus-verknuepfungen)(-|$)/,
  apps: /(^|-)apps?(-|$)/,
  pages:
    /^(wissen|seiten?|page|project-pages|editor|block|inhaltsverzeichnis|erwaehnung(en)?|einbetten|link-einfuegen|oberflaeche-(seiten?|seitenversionen|teamspaces|papierkorb-seiten)|aufgaben-seiten|apps-auf-seiten|export-json-wissen|suche-seiten|uebernahme-seiten|board-einbetten|bases-einbetten)(-|$)/,
  boards: /(^|-)boards?(-|$)/,
  chat: /(^|-)chat(-|$)/,
  files:
    /(^|-)(dateien|datei|dateiablage|anhaenge|speichergrenze|html-vorschau|virenscan)(-|$)/,
  search: /(^|-)suche(-|$)/,
  calendar: /(^|-)kalender(-|$)/,
  notifications: /(^|-)(hinweise|erwaehnung(en)?|deadline)(-|$)/,
  automations:
    /(^|-)(automatisierung|automations|webhooks|workflows|regeln)(-|$)/,
  imports: /(^|-)(uebernahme|import)(-|$)/,
  exports: /(^|-)(export|exporte|archiv)(-|$)/,
  templates: /(^|-)(templates?|vorlagen|built-in|begin)(-|$)/,
  audit: /(^|-)protokoll(-|$)/,
  agents:
    /(^|-)(agents?|mcp|assistenten|assistent|instructions|anweisungen|api)(-|$)/,
  places:
    /^(workspaces?|ort-loeschen|eigene-projekte|eigene-domain|umzug|uebergabe|place|projects?|projekte?|team-projects|persoenlicher-bereich|bereich-export|ausscheiden|new-section|oberflaeche-(ort-loeschen|eigene-projekte|persoenlicher-bereich|teamspaces)|wissen-(teamspaces|umzug)|bases-orte|export-persoenlich|uebersicht-workspace|verweise|former-name)(-|$)/,
  access:
    /^(eigene-rollen|rollen|zugriffe?|mitglieder|members|permissions|konto|people|personen|seite-personen|uebergabe)(-|$)/,
  inspection: /(^|-)einsicht(-|$)/,
  public:
    /(^|-)(oeffentlich|gast|teilen|eigene-domain|bot-schutz|fremder-rahmen)(-|$)/,
  symbols: /(^|-)symbole(-|$)/,
  instance:
    /(^|-)(instanz|instance|instance-overview|betrieb|einstellungen|plattform|konten|lizenzen|version|uebersicht|speichergrenze)(-|$)/,
  frame:
    /^(seitenleiste|leiste|page-loading|visited-pages|new-section|instanz-wechsel|iphone|chat-phone|hinweise|hinweise-handy|meine-aufgaben|menue-tastatur|gesten|suche|workspace-overview|workspace-begin|einstellungen|konto|fehlerseite|oberflaeche-rahmen)$/,
  // One test of each kind of screen, for components that all of them use.
  components:
    /^(aufgabe|aufgabe-beschreibung|aufgabe-darstellung|ansichten|tabelle|bases|bases-ansichten|bases-eintrag|apps-editor|seiten|seite-schreiben|page-fields|dateien|boards-bereich|chat|kalender|meine-aufgaben|mitglieder|regeln|einstellungen|seitenleiste|iphone|gesten|ziehen|menue-tastatur|block-\w+|date-field|field-error|focus-look|own-controls|people-menu|personen-auswahl|select-list|tooltips|quiet-text|hinweise-handy|fehlerseite|oberflaeche-.+)$/,
  live: /^(sync|strom-grenze|wissen-(gemeinsam|anwesenheit)|aufgaben-(gemeinsam|beschreibung-gemeinsam)|board-(gemeinsam|verbindung|gast-verbindung)|chat-stream|workspace-loeschen-live)(-|$)/,
  previews:
    /^(wissen-(links|linkvorschau)|link-einfuegen|chat-links|kalender-andere|uebersicht-version)$/,
} satisfies Record<string, RegExp>;

export type Area = keyof typeof AREAS;

/** Runs for every pull request: what keeps workspaces and projects apart, and signing in with a browser. */
const ALWAYS =
  /^(zugriff-.+|token-.+|permissions|members|workspaces(-.+)?|projects|api-grenzen|wege-grenzen|plattform-.+|auth|suche-rechte|eigene-projekte-sichtbarkeit|persoenlicher-bereich-sichtbarkeit|anmelden|zugriffe|projekte)$/;

/** `all` runs every test, a list the tests of these areas, [] none but those of ALWAYS. The first match counts. */
const RULES: [RegExp, Area[] | "all"][] = [
  [/^tests\/compat\/(shape\.ts$|webhooks\/)/, ["automations"]],
  // Checked by lint, unit tests and builds alone.
  [/^(docs\/|LICENSE$|[^/]+\.md$|\.gitignore$|\.prettier|eslint\.config)/, []],
  [
    /^(tests\/(compat|load)\/|tests\/[^/]+\.test\.ts$|\.github\/dependabot)/,
    [],
  ],
  [/^src\/.*\.test\.tsx?$/, []],
  // The rule of lint, the glossary and the list of what is not translated yet.
  [/^(eslint-rules\/|src\/i18n\/([^/]+\.md|not-translated\.json)$)/, []],
  // Measures on request, no check runs it.
  [
    /^\.github\/(workflows\/click-times\.yml|scripts\/measure-click-times\.sh)$/,
    [],
  ],
  [/^tests\/integration-seconds\.json$/, []],

  // Signing in, permissions and access.
  [
    /^src\/(proxy\.ts|lib\/(auth|access|permissions|roles|groups|invitations|accounts|tokens|shares|bot-protection|db)\/)/,
    "all",
  ],
  [
    /^src\/app\/(anmelden|app-anmeldung|einladung|passwort-\w+|verbinden|\.well-known)\//,
    "all",
  ],
  [
    /^src\/app\/\(app\)\/(admin\/anmeldung\/|konto\/(sicherheit|zwei-faktor)\/|konto\/tokens\/.*actions\.ts)/,
    "all",
  ],
  [/^src\/app\/\(app\)\/konto\/tokens\//, ["access", "agents"]],
  [/^src\/app\/api\/auth\//, "all"],
  [/^src\/lib\/mcp\/(route|server|rights)\.ts$/, "all"],
  [/^src\/lib\/api\/endpoints\/(zugriff|rollen|app-access)\.ts$/, "all"],

  [/^src\/app\/_ui\/(open-as|guest-link|revoke-tokens|sign-out)/, "all"],

  // Every area has files that decide who may do what.
  [
    /^src\/(lib|collab|app\/api)\/(.*\/)?(access|external-access|history-access|members|roles|rights|scopes|guests?|guest-(change|cookie|images|rules)|sign-in|sign-in-keys|workspace-tokens|place-(groups|member-answer)|responsible-group)\.ts$/,
    "all",
  ],
  [
    /^src\/app\/api\/v1\/.*\/(access|editors|groups|members|roles|shared-pages)\//,
    "all",
  ],
  [/^src\/app\/api\/v1\/shared-pages\//, "all"],
  [/^src\/app\/g\//, "all"],
  [
    /^src\/app\/\(app\)\/workspaces\/\[id\]\/(rollen|gruppen|mitglieder|zugriffe)\/actions\.ts$/,
    "all",
  ],

  // What an area brings to workflows.
  [/^src\/lib\/tasks\/workflow\.ts$/, ["tasks", "automations"]],
  [/^src\/lib\/bases\/workflow\.ts$/, ["bases", "automations"]],
  [/^src\/lib\/notifications\/workflow\.ts$/, ["notifications", "automations"]],
  [/^src\/app\/_ui\/page-loading\//, ["frame", "components"]],

  // A module belongs to its own area, whatever its files are called.
  [/^src\/lib\/workflows\//, ["automations", "templates", "exports"]],
  [
    /^src\/(app\/api\/v1\/(.*\/)?workflow(s|-directory)|lib\/api\/endpoints\/workflows)(\/|\.)/,
    ["automations"],
  ],
  [/^src\/lib\/pages\/collab\//, ["pages", "live"]],
  [/^src\/lib\/(pages|diff)\//, ["pages"]],
  [/^src\/lib\/tasks\//, ["tasks"]],
  [/^src\/lib\/(bases|formulas)\//, ["bases"]],
  [/^src\/lib\/apps\//, ["apps"]],
  [/^src\/lib\/boards\//, ["boards"]],
  [/^src\/lib\/chat\//, ["chat"]],
  [/^src\/lib\/files\//, ["files"]],
  [/^src\/lib\/templates\//, ["templates"]],
  [/^src\/lib\/export\//, ["exports"]],
  [/^src\/lib\/import\//, ["imports"]],
  [/^src\/lib\/search\//, ["search"]],
  [/^src\/lib\/notifications\//, ["notifications"]],
  [/^src\/lib\/instance-\w+\//, ["instance"]],
  [/^src\/lib\/links\//, ["pages", "tasks", "boards"]],
  [/\/comments(\/|\.)|\/comments$/, ["tasks", "bases"]],
  [/^src\/app\/api\/v1\/pages\/\[pageId\]\/fields\//, ["pages", "tasks"]],
  [
    /^src\/app\/_ui\/(field|saved-view|status|short-id)[\w-]*\./,
    ["components", "tasks"],
  ],
  [
    /^src\/app\/\(app\)\/workspaces\/\[id\]\/(rollen|gruppen|mitglieder|zugriffe)\//,
    ["access", "places"],
  ],

  // Parts of a place come before the place itself.
  [/\/(einsicht|inspections?)(\/|\.)/, ["inspection"]],
  [
    /\/(public-|eigene-domain|app-oeffentlich|app-daten|fremder)|^src\/app\/(s|g)\/|^src\/app\/\(app\)\/.*\/geteilt\/|\/(shared-pages|geteilte-seiten)/,
    ["public", "apps"],
  ],
  [/\/chat(\/|-|\.)|\/place-chat/, ["chat"]],
  [
    /\/(regeln|rules|automations|automatisierung|webhooks|base-automations|base-webhooks)(\/|\.)/,
    ["automations"],
  ],
  [
    /\/(seiten-import|page-import|page-imports|seitenimport)(\/|\.)/,
    ["imports", "pages"],
  ],
  [
    /\/(import|imports|importieren|base-imports|uebernahme)(\/|\.)/,
    ["imports"],
  ],
  [/\/(export|base-export|workspace-export|place-export)(\/|\.)/, ["exports"]],
  [/\/(vorlagen|templates?|template-uses)(\/|\.)/, ["templates"]],
  [/\/(protokoll|audit|audit-labels)(\/|\.)/, ["audit"]],
  [
    /\/(agents|agent-work|anweisungen|instructions|assistenten|assistants|next-task|agentenarbeit|mcp)(\/|\.)/,
    ["agents"],
  ],
  [/\/(kalender|calendars?|calendar-dates)(\/|\.|-)/, ["calendar"]],
  [
    /\/(app-editor|apps|app-entries|app-forms|app-page|app-button)(\/|\.)|^src\/app\/\(base-app\)\//,
    ["apps"],
  ],
  [
    /\/(boards?|board-inhalt|board-actions|board-version-actions)(\/|\.)/,
    ["boards"],
  ],
  [
    /\/(dateien|files?|file-folders|storage|speicher|dateiablage|dateiaufraeumen|dateipapierkorb|attachments|uploads|clamav|virenscan|html-\w+|moving-files)(\/|\.|-)|^src\/(reader|preview)\/|^src\/lib\/reader\//,
    ["files"],
  ],
  [
    /\/(bases?|base-[\w-]+|formulas?|chart|entry-form|entry-(list|section|table)|entries|linking-entr\w+)(\/|\.|-)/,
    ["bases"],
  ],
  [
    /\/(aufgaben|tasks?|task-\w+|gantt|tabelle|felder|fields?|field-[\w-]+|custom-fields|kataloge|catalogs|views?|ansichten|saved-view[\w-]*|zeitplan|resolve-task-ids|short-id|subtask[\w-]*|milestone|comments?|status|label)(\/|\.)/,
    ["tasks"],
  ],
  [/\/projekte\/\[projectId\]\/board\//, ["tasks"]],
  [
    /\/(wissen|seiten|dokumentation|pages?|page-[\w-]+|new-page|editor|embed|diff|projektwissen|verweise|links|link-[\w-]+)(\/|\.)/,
    ["pages"],
  ],
  [/\/(suche|search|target-search)(\/|\.)/, ["search"]],
  [
    /\/(hinweise|notifications|push-\w+|watch|watch-actions|zusammenarbeit)(\/|\.)|^src\/app\/sw\.js\//,
    ["notifications"],
  ],
  [/\/(symbols?|symbol-[\w-]+|symbole|symbol-images)(\/|\.)/, ["symbols"]],
  [
    /\/(rollen|gruppen|mitglieder|zugriffe|people|people-[\w-]+|place-access[\w-]*|person\w*|zugriffsuebersicht|freigaben|responsible-group|share-[\w-]+|group-\w+)(\/|\.)/,
    ["access", "places"],
  ],
  [
    /\/(persoenlich|personal|personal-\w+|persoenliche-bereiche|places?|place-[\w-]+|projects?|projekte|teamspaces?|workspaces|papierkorb|ortspapierkorb|uebergabe|handover[\w-]*)(\/|\.)/,
    ["places"],
  ],
  [
    /\/(admin|instance[\w-]*|betrieb|health|releases|licenses|lizenzen|mail|log)(\/|\.)|^src\/cli\//,
    ["instance"],
  ],
  [/\/konto\//, ["access", "instance"]],
  [/\/sync(\/|\.)|^src\/collab\//, ["live", "pages", "boards"]],
  [/\/link-previews\/|^src\/fetcher\//, ["previews", "calendar"]],
  [
    /^src\/app\/_ui\/(app-frame|app-icon|account-menu|area-bar|area-nav|bar-frame|instance-frame|mode-switch|nav-\w+|own-places|phone-bar|settings-(nav|sidebar)|sidebar[\w-]*|workspace-(frame|mark)|unread)\.tsx?$/,
    ["frame"],
  ],
  [/^src\/app\/_ui\/|^src\/app\/globals\.css$/, ["components", "frame"]],
  // The registry, the document and the helpers of the API. Its route signs in, so that one is not here.
  [
    /^src\/lib\/api\/(batch|changes|contract|entry-toon|event-stream|input|input-message|limits|openapi|operation-key|params|place-line|query|registry|idempotency)[\w-]*\.ts$/,
    ["agents", "live"],
  ],
];

/** What a migration changes, by the name of the table or function without its schema. The first match counts. */
const TABLES: [RegExp, Area[] | "all"][] = [
  [
    /^(auth_|account|api_token|token_|role|permission|place_(member|group)|workspace_member|project_member|base_editor|page_editor|invitation|bot_|public_share|page_share|board_guest)|(^|_)(may|can|access|permission|role|sign|acting|readable|visible|sees|covers|only)(_|$)/,
    "all",
  ],
  [/(^|_)audit(_|$)/, ["audit"]],
  [/(^|_)inspect\w*(_|$)/, ["inspection"]],
  [/(^|_)chats?(_|$)/, ["chat"]],
  [/^(base_)?app(_|$)|(^|_)base_app|(^|_)apps?(_|$)/, ["apps"]],
  [/(^|_)templates?(_|$)|^workspace_begin/, ["templates"]],
  [/(^|_)(bases?|formulas?|entry|entries)(_|$)/, ["bases"]],
  [/(^|_)boards?(_|$)/, ["boards"]],
  [/(^|_)(pages?|document|content|teamspace)(_|$)/, ["pages"]],
  [/(^|_)(calendars?|feed)(_|$)/, ["calendar"]],
  [/(^|_)(files?|storage)(_|$)/, ["files"]],
  [
    /(^|_)(tasks?|fields?|milestone|label|status|saved_view|deadline|comment)(_|$)/,
    ["tasks"],
  ],
  [/(^|_)search(_|$)/, ["search"]],
  [/(^|_)(notif\w+|watch|push)(_|$)/, ["notifications"]],
  [/(^|_)(automations?|webhooks?)(_|$)/, ["automations"]],
  [/(^|_)(agents?|instructions)(_|$)/, ["agents"]],
  [/(^|_)symbols?(_|$)/, ["symbols"]],
  [
    /(^|_)(personal|places?|projects?|workspaces?|handover|departure)(_|$)/,
    ["places"],
  ],
  [/^(instance|release|service)_/, ["instance"]],
];

const stem = (path: string) => basename(path).replace(/\.(test|spec)\.ts$/, "");
const isTest = (path: string) => /\.(test|spec)\.ts$/.test(path);

type Scope = { areas: Set<Area>; tests: Set<string> };
/** Undefined means every test. */
type Result = Scope | undefined;

/** The names of what the statements of a migration create, change, drop or fill. */
function changedObjects(sql: string) {
  const code = sql
    .replace(/--.*$/gm, "")
    // What a function does when it is called changes nothing yet, a DO block does.
    .replace(/\bAS\s+\$(\w*)\$[\s\S]*?\$\1\$/gi, "");
  const named = (pattern: RegExp) =>
    [...code.matchAll(pattern)].map((match) => match[1]!.toLowerCase());
  const created = named(
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION|VIEW|SEQUENCE|TYPE)\s+(?:IF\s+NOT\s+EXISTS\s+)?app\.(\w+)/gi,
  );
  const isNew = (name: string | undefined) =>
    name !== undefined && created.includes(name.toLowerCase());
  // The objects of each GRANT and REVOKE. One without a name of ours is about all of them or a role.
  const granted = [...code.matchAll(/\b(?:GRANT|REVOKE)\b[^;]*/gi)].flatMap(
    ([statement]) => {
      const names = [...statement.matchAll(/\bapp\.(\w+)/gi)];
      return names.length > 0 ? names.map((match) => match[1]) : [undefined];
    },
  );
  return {
    names: [
      ...created,
      ...named(
        /\b(?:ALTER|DROP)\s+(?:(?:MATERIALIZED\s+)?VIEW|TABLE|FUNCTION|TYPE|SEQUENCE)\s+(?:IF\s+EXISTS\s+|ONLY\s+)*app\.(\w+)/gi,
      ),
      ...named(/\bON\s+(?:ONLY\s+)?app\.(\w+)/gi),
      ...named(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+app\.(\w+)/gi),
    ],
    // Who sees or uses something that exists already is a question of access.
    changesAccess: [
      ...granted,
      ...named(/\bPOLICY\s+(?:IF\s+EXISTS\s+)?\w+\s+ON\s+app\.(\w+)/gi),
      ...named(
        /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+|ONLY\s+)*app\.(\w+)\s+(?:NO\s+FORCE|FORCE|ENABLE|DISABLE)\s+ROW\b/gi,
      ),
    ].some((name) => !isNew(name)),
  };
}

/** The tests that use a file of the tests, directly or through another one. Every mention of its name counts. */
function usersOf(path: string, sources: Map<string, string>) {
  const found = new Set([path]);
  for (const user of found) {
    const name = basename(user).replace(/\.tsx?$/, "");
    for (const [other, text] of sources) {
      if (!isTest(user) && text.includes(name)) found.add(other);
    }
  }
  return [...found].filter((file) => file !== path && isTest(file));
}

/** The areas and tests that these changed files reach. */
export function scopeOf(
  changed: string[],
  read: (path: string) => string | undefined,
  sources: Map<string, string>,
  explain: (line: string) => void = () => {},
): Result {
  const areas = new Set<Area>();
  const tests = new Set<string>();
  let isAll = false;
  const add = (path: string, chosen: Area[] | "all" | undefined) => {
    explain(
      `${path}: ${chosen === undefined ? "no rule, every test" : chosen === "all" ? "every test" : chosen.join(", ") || "no area"}`,
    );
    if (chosen === undefined || chosen === "all") isAll = true;
    else for (const area of chosen) areas.add(area);
  };
  for (const path of changed) {
    // The stack and the configuration load these, no test names them.
    if (/^tests\/integration\/(setup\.ts|.*\.mjs)$/.test(path))
      add(path, "all");
    else if (/^tests\/(integration|browser)\//.test(path)) {
      const text = read(path);
      const users = isTest(path) ? [path] : usersOf(path, sources);
      // A deleted file no longer matters, the tests that used it changed as well.
      if (text === undefined) continue;
      if (users.length === 0) add(path, undefined);
      else {
        explain(`${path}: ${users.length} test(s)`);
        for (const user of users) tests.add(user);
      }
    } else if (/^db\/migrations\//.test(path)) {
      const sql = read(path);
      const { names, changesAccess } = changedObjects(sql ?? "");
      if (changesAccess) add(`${path} (access)`, "all");
      else if (names.length === 0) add(path, undefined);
      for (const name of new Set(names)) {
        add(
          `${path} (${name})`,
          TABLES.find(([pattern]) => pattern.test(name))?.[1],
        );
      }
    } else {
      add(path, RULES.find(([pattern]) => pattern.test(path))?.[1]);
    }
  }
  return isAll ? undefined : { areas, tests };
}

/** A test without an area always runs, so a new one is never left out. */
export function isChosen(path: string, scope: Result): boolean {
  if (!scope || scope.tests.has(path)) return true;
  const name = stem(path);
  const own = (Object.keys(AREAS) as Area[]).filter((area) =>
    AREAS[area].test(name),
  );
  return (
    ALWAYS.test(name) ||
    own.length === 0 ||
    own.some((area) => scope.areas.has(area))
  );
}

/** As many jobs as it takes to stay at about this time, which leaves a check at about a quarter of an hour. */
const SECONDS_PER_PART = 540;
const SECONDS_PER_BROWSER_TEST = 15;
const MOST_PARTS = { integration: 7, browser: 2 };

const seconds: Record<string, number> = measured;
const average =
  Object.values(seconds).reduce((sum, it) => sum + it, 0) /
  Object.keys(seconds).length;

export const secondsOf = (paths: string[]) =>
  paths.reduce((sum, path) => sum + (seconds[basename(path)] ?? average), 0);

const parts = (total: number, most: number) =>
  Array.from(
    {
      length: Math.min(most, Math.max(1, Math.ceil(total / SECONDS_PER_PART))),
    },
    (_, index) => index + 1,
  );

export function plan(integration: string[], browser: string[]) {
  return {
    integration: parts(secondsOf(integration), MOST_PARTS.integration),
    browser: parts(
      browser.length * SECONDS_PER_BROWSER_TEST,
      MOST_PARTS.browser,
    ),
  };
}

function main(base: string | undefined) {
  const list = (folder: string) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .map((name) => join(folder, name))
      .toSorted();
  const files = [INTEGRATION, BROWSER].flatMap(list);
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  const sources = new Map(
    files.filter((it) => /\.tsx?$/.test(it)).map((it) => [it, read(it) ?? ""]),
  );

  let scope: Result;
  if (base) {
    const changed = execFileSync(
      "git",
      ["diff", "-z", "--name-only", "--no-renames", base, "HEAD"],
      { encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean);
    console.log("Changed files and what they choose:");
    scope = scopeOf(changed, read, sources, (line) => console.log(`  ${line}`));
  }

  const tests = files.filter(isTest);
  const choose = (folder: string) => {
    const all = tests.filter((it) => it.startsWith(`${folder}/`));
    const chosen = all.filter((it) => isChosen(it, scope));
    const left = all.filter((it) => !chosen.includes(it));
    console.log(`\n${folder}: ${chosen.length} of ${all.length} files`);
    console.log(`  Chosen: ${chosen.map(stem).join(" ")}`);
    console.log(
      `  Left to the final check: ${left.map(stem).join(" ") || "-"}`,
    );
    return { all, chosen };
  };
  const integration = choose(INTEGRATION);
  const browser = choose(BROWSER);
  const jobs = plan(integration.chosen, browser.chosen);
  const summary =
    `${integration.chosen.length} of ${integration.all.length} integration test files in ${jobs.integration.length} job(s), ` +
    `${browser.chosen.length} of ${browser.all.length} browser test files in ${jobs.browser.length} job(s) per browser` +
    (scope ? `. Areas: ${[...scope.areas].join(", ") || "none"}` : "");
  console.log(`\n::notice title=Selected tests::${summary}`);

  const args = ({ all, chosen }: { all: string[]; chosen: string[] }) =>
    chosen.length === all.length ? "" : chosen.join(" ");
  const output = {
    integration: args(integration),
    "integration-parts": JSON.stringify(jobs.integration),
    browser: args(browser),
    "browser-parts": JSON.stringify(jobs.browser),
  };
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(output)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
  }
}

if (process.argv[1] === import.meta.filename) main(process.argv[2]);
