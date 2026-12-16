import type { ActorRef } from "../_ui/actor";
import type { FieldDefinition, FieldValue } from "../_ui/custom-field";
import type { StatusOption } from "../_ui/status";

// Sample data of the prototype. Nothing here reaches the server.

export const TODAY = "2026-12-16";
export const WORKSPACE = "Studio Nord";
export const PROJECT = "Website Weingut Sander";

export const anna: ActorRef = { kind: "person", name: "Anna Berger" };
export const jonas: ActorRef = { kind: "person", name: "Jonas Keller" };
export const mira: ActorRef = {
  kind: "person",
  name: "Mira Vogt",
  external: true,
};
export const petra: ActorRef = {
  kind: "person",
  name: "Petra Sander",
  external: true,
};
export const nachtlauf: ActorRef = {
  kind: "agent",
  name: "Nachtlauf",
  account: "Anna",
};
export const textpruefer: ActorRef = {
  kind: "agent",
  name: "Textprüfer",
  account: "Jonas",
};
/** People a task can be assigned to. */
export const PEOPLE = [anna, jonas, mira].map((p) => p.name);

export const STATUSES: StatusOption[] = [
  { id: "offen", name: "Offen", category: "open" },
  { id: "arbeit", name: "In Arbeit", category: "open", progress: 0.5 },
  { id: "wartet", name: "Wartet auf Kundin", category: "open", progress: 0.75 },
  { id: "erledigt", name: "Erledigt", category: "done" },
  { id: "verworfen", name: "Verworfen", category: "discarded" },
];
export const DONE = "erledigt";
export const statusOf = (id: string) => STATUSES.find((s) => s.id === id)!;

export const SECTIONS = ["Konzept", "Gestaltung", "Umsetzung", "Livegang"];

/** A field of the workspace catalogue bound to this project. */
export interface ProjectField extends FieldDefinition {
  required: boolean;
  defaultValue?: FieldValue;
}

export const FIELDS: ProjectField[] = [
  {
    id: "aufwand",
    name: "Aufwand",
    type: "number",
    unit: "h",
    required: true,
  },
  {
    id: "seitentyp",
    name: "Seitentyp",
    type: "select",
    required: false,
    options: [
      { id: "start", name: "Startseite" },
      { id: "inhalt", name: "Inhaltsseite" },
      { id: "shop", name: "Shop" },
      { id: "formular", name: "Formular" },
      { id: "landing", name: "Aktionsseite", inactive: true },
    ],
  },
  {
    id: "freigabe",
    name: "Freigabe bis",
    type: "date",
    required: false,
  },
  {
    id: "abgenommen",
    name: "Abgenommen",
    type: "checkbox",
    required: false,
    defaultValue: false,
  },
  {
    id: "geraete",
    name: "Geprüft auf",
    type: "multiselect",
    required: false,
    options: [
      { id: "iphone", name: "iPhone" },
      { id: "android", name: "Android" },
      { id: "desktop", name: "Desktop" },
    ],
  },
  { id: "kontakt", name: "Rückfragen an", type: "person", required: false },
  { id: "hinweis", name: "Hinweis", type: "text", required: false },
];

/** Fields of the workspace catalogue this project does not use yet. */
export const CATALOG: ProjectField[] = [
  {
    id: "kosten",
    name: "Fremdkosten",
    type: "number",
    unit: "€",
    required: false,
  },
  {
    id: "sprache",
    name: "Sprache",
    type: "select",
    required: false,
    options: [
      { id: "de", name: "Deutsch" },
      { id: "en", name: "Englisch" },
    ],
  },
];

export interface Comment {
  actor: ActorRef;
  at: string;
  text: string;
}

export interface HistoryEntry {
  actor: ActorRef;
  at: string;
  text: string;
}

export interface Claim {
  actor: ActorRef;
  since: string;
  /** Minutes of the claim that are left, out of `minutes`. */
  left: number;
  minutes: number;
}

export interface Task {
  id: string;
  title: string;
  section: string;
  status: string;
  assignee?: string;
  planned?: string;
  deadline?: string;
  milestone?: boolean;
  parent?: string;
  dependsOn: string[];
  documents: string[];
  claim?: Claim;
  description: string;
  fields: Record<string, FieldValue>;
  comments: Comment[];
  history: HistoryEntry[];
  changed: string;
}

const base = {
  dependsOn: [],
  documents: [],
  comments: [],
  fields: {},
  changed: "2026-12-11",
  history: [
    { actor: anna, at: "11.12., 09:12", text: "hat die Aufgabe angelegt" },
  ],
} satisfies Partial<Task>;

export const TASKS: Task[] = [
  {
    ...base,
    id: "WS-1",
    title: "Seitenstruktur festlegen",
    section: "Konzept",
    status: "erledigt",
    assignee: anna.name,
    planned: "2026-12-07",
    documents: ["konzept"],
    description:
      "Alle Seiten mit Zweck und Reihenfolge im Menü. Grundlage ist das Gespräch mit Petra Sander vom 2. Dezember.",
    fields: { aufwand: 4, abgenommen: true },
    changed: "2026-12-08",
  },
  {
    ...base,
    id: "WS-2",
    title: "Texte der Rebsorten-Seiten prüfen",
    section: "Konzept",
    status: "arbeit",
    assignee: jonas.name,
    planned: "2026-12-16",
    documents: ["stimme"],
    claim: { actor: textpruefer, since: "14:02", left: 12, minutes: 30 },
    description:
      "Neun Rebsorten-Seiten gegen den Leitfaden prüfen.\n\n- Anrede durchgehend „Sie“\n- Keine Superlative\n- Restzucker immer in g/l",
    fields: { aufwand: 3, seitentyp: "inhalt", kontakt: jonas.name },
    comments: [
      {
        actor: textpruefer,
        at: "heute, 14:11",
        text: "Sechs von neun Seiten geprüft. Bei Riesling und Silvaner steht der Restzucker in Prozent, ich habe beide Stellen auf g/l geändert.",
      },
    ],
    changed: TODAY,
  },
  {
    ...base,
    id: "WS-3",
    title: "Startseite gestalten",
    section: "Gestaltung",
    status: "arbeit",
    assignee: anna.name,
    planned: "2026-12-17",
    deadline: "2026-12-18",
    documents: ["konzept"],
    claim: { actor: anna, since: "13:20", left: 60, minutes: 120 },
    description:
      "Entwurf für Handy und Desktop. Oben der Blick vom Steilhang über den Fluss, darunter die drei Weine der Saison und der nächste Termin im Hofladen.",
    fields: {
      aufwand: 12,
      seitentyp: "start",
      freigabe: "2026-12-18",
      abgenommen: false,
      geraete: ["iphone"],
    },
    changed: TODAY,
  },
  {
    ...base,
    id: "WS-4",
    title: "Weinliste mit Filtern bauen",
    section: "Umsetzung",
    status: "arbeit",
    assignee: anna.name,
    planned: "2026-12-16",
    deadline: "2026-12-19",
    dependsOn: ["WS-1"],
    documents: ["konzept", "stimme"],
    claim: { actor: nachtlauf, since: "13:54", left: 34, minutes: 60 },
    description:
      "42 Weine aus der Preisliste als filterbare Liste.\n\n- Filter: Rebsorte, Jahrgang, Restsüße\n- Preis je Flasche und je Liter\n- Ausverkaufte Weine bleiben sichtbar und lassen sich nicht bestellen",
    fields: {
      aufwand: 14.5,
      seitentyp: "shop",
      abgenommen: false,
      geraete: ["iphone", "desktop"],
      kontakt: anna.name,
      hinweis: "Preisliste gilt ab Januar",
    },
    comments: [
      {
        actor: petra,
        at: "gestern, 17:40",
        text: "Bitte den Literpreis nicht vergessen, danach wurden wir bei der letzten Prüfung gefragt.",
      },
      {
        actor: nachtlauf,
        at: "heute, 02:18",
        text: "Literpreis ergänzt. Der Filter nach Restsüße ist fertig, der nach Jahrgang folgt. Bei drei Weinen fehlt der Jahrgang in der Preisliste.",
      },
      {
        actor: anna,
        at: "heute, 09:05",
        text: "Die drei sind Cuvées ohne Jahrgang. Bitte als „ohne Jahrgang“ führen.",
      },
    ],
    history: [
      {
        actor: nachtlauf,
        at: "heute, 13:54",
        text: "hat die Aufgabe übernommen",
      },
      {
        actor: anna,
        at: "heute, 09:07",
        text: "hat Aufwand von 12 h auf 14,5 h geändert",
      },
      {
        actor: nachtlauf,
        at: "heute, 02:16",
        text: "hat WS-13 auf Erledigt gesetzt",
      },
      {
        actor: nachtlauf,
        at: "heute, 01:30",
        text: "hat den Status von Offen auf In Arbeit geändert",
      },
      { actor: anna, at: "11.12., 09:12", text: "hat die Aufgabe angelegt" },
    ],
    changed: TODAY,
  },
  {
    ...base,
    id: "WS-13",
    title: "Filter nach Restsüße",
    section: "Umsetzung",
    status: "erledigt",
    assignee: anna.name,
    parent: "WS-4",
    description: "Trocken, halbtrocken, lieblich nach Restzucker in g/l.",
    fields: { aufwand: 2, seitentyp: "shop" },
    changed: TODAY,
  },
  {
    ...base,
    id: "WS-14",
    title: "Filter nach Jahrgang",
    section: "Umsetzung",
    status: "offen",
    assignee: anna.name,
    parent: "WS-4",
    description: "Cuvées ohne Jahrgang stehen unter „ohne Jahrgang“.",
    fields: { aufwand: 1.5, seitentyp: "shop" },
    changed: TODAY,
  },
  {
    ...base,
    id: "WS-5",
    title: "Versandkosten im Warenkorb anzeigen",
    section: "Umsetzung",
    status: "offen",
    assignee: jonas.name,
    planned: "2026-12-21",
    dependsOn: ["WS-4"],
    description: "Bis 11 Flaschen 7,90 €, ab 12 Flaschen frei.",
    fields: { aufwand: 5, seitentyp: "shop", abgenommen: false },
  },
  {
    ...base,
    id: "WS-6",
    title: "Altersprüfung vor der Bestellung",
    section: "Umsetzung",
    status: "wartet",
    assignee: jonas.name,
    deadline: "2026-12-22",
    description:
      "Die Anwältin des Weinguts klärt, ob die Abfrage des Geburtsdatums genügt oder der Versand prüfen muss.",
    fields: { seitentyp: "formular", hinweis: "Antwort bis 18.12. zugesagt" },
  },
  {
    ...base,
    id: "WS-7",
    title: "Fotos vom Weinberg auswählen",
    section: "Gestaltung",
    status: "wartet",
    assignee: mira.name,
    planned: "2026-12-15",
    deadline: "2026-12-17",
    description:
      "Zwölf Bilder aus dem Herbsttermin, davon drei im Hochformat für das Handy.",
    fields: { aufwand: 3, freigabe: "2026-12-17", kontakt: mira.name },
    comments: [
      {
        actor: mira,
        at: "Montag, 11:32",
        text: "Vorauswahl mit 31 Bildern liegt bei Petra.",
      },
    ],
  },
  {
    ...base,
    id: "WS-8",
    title: "Kontaktformular mit Anfahrt",
    section: "Umsetzung",
    status: "offen",
    assignee: anna.name,
    planned: "2026-12-22",
    description:
      "Formular mit Name, E-Mail und Nachricht. Darunter Anfahrt mit Karte und Öffnungszeiten des Hofladens.",
    fields: { aufwand: 0, seitentyp: "formular", abgenommen: false },
  },
  {
    ...base,
    id: "WS-9",
    title: "Weiterleitungen der alten Adressen einrichten",
    section: "Livegang",
    status: "offen",
    planned: "2027-01-08",
    documents: ["livegang"],
    description: "68 alte Adressen auf die neuen Seiten leiten.",
    fields: { aufwand: 2.5 },
  },
  {
    ...base,
    id: "WS-11",
    title: "Newsletter-Anmeldung einbauen",
    section: "Umsetzung",
    status: "verworfen",
    description:
      "Petra Sander möchte vorerst keinen Newsletter. Termine stehen auf der Startseite.",
    fields: { aufwand: 4, seitentyp: "formular" },
  },
  {
    ...base,
    id: "WS-12",
    title: "Neue Website ist online",
    section: "Livegang",
    status: "offen",
    assignee: anna.name,
    deadline: "2027-01-15",
    milestone: true,
    dependsOn: ["WS-5", "WS-6", "WS-9"],
    documents: ["livegang"],
    description: "Umzug der Domain und letzte Prüfung mit Petra Sander.",
    fields: { aufwand: 0 },
  },
];

export interface DocumentVersion {
  number: number;
  actor: ActorRef;
  at: string;
  note: string;
  text: string;
}

export interface ProjectDocument {
  id: string;
  title: string;
  type: string;
  changed: string;
  versions: DocumentVersion[];
}

const concept1 = `# Ziel

Die neue Website verkauft Wein ab Hof und per Versand. Sie ersetzt die Seite von 2014.

# Zielgruppen

- Stammkunden aus der Region
- Gäste der Straußwirtschaft

# Seiten

Startseite, Weine, Weingut, Termine, Kontakt.

# Weinliste

Alle Weine stehen in einer Liste. Preise gelten je Flasche.`;

const concept2 = concept1
  .replace(
    "- Gäste der Straußwirtschaft",
    "- Gäste der Straußwirtschaft\n- Gastronomie mit Abnahme ab 60 Flaschen",
  )
  .replace("Termine, Kontakt.", "Termine, Hofladen, Kontakt.");

const concept3 = concept2.replace(
  "Alle Weine stehen in einer Liste. Preise gelten je Flasche.",
  "Alle 42 Weine stehen in einer Liste mit Filtern für Rebsorte und Jahrgang. Preise gelten je Flasche.",
);

const concept4 = concept3.replace(
  "mit Filtern für Rebsorte und Jahrgang. Preise gelten je Flasche.",
  "mit Filtern für Rebsorte, Jahrgang und Restsüße. Preise stehen je Flasche und je Liter.\n\nAusverkaufte Weine bleiben sichtbar.",
);

export const DOCUMENTS: ProjectDocument[] = [
  {
    id: "konzept",
    title: "Konzept der Website",
    type: "Konzept",
    changed: TODAY,
    versions: [
      {
        number: 1,
        actor: anna,
        at: "2.12., 16:20",
        note: "Dokument angelegt",
        text: concept1,
      },
      {
        number: 2,
        actor: anna,
        at: "4.12., 10:05",
        note: "Gastronomie und Hofladen ergänzt",
        text: concept2,
      },
      {
        number: 3,
        actor: jonas,
        at: "10.12., 15:48",
        note: "Filter der Weinliste",
        text: concept3,
      },
      {
        number: 4,
        actor: nachtlauf,
        at: "heute, 02:21",
        note: "Restsüße und Literpreis aus WS-4",
        text: concept4,
      },
    ],
  },
  {
    id: "stimme",
    title: "Stimme und Wortwahl",
    type: "Leitfaden",
    changed: "2026-12-09",
    versions: [
      {
        number: 1,
        actor: jonas,
        at: "8.12., 11:00",
        note: "Dokument angelegt",
        text: `# Anrede

Wir schreiben „Sie“ und bleiben freundlich und knapp.

# Wein beschreiben

Erst Rebsorte und Lage, dann Geschmack.`,
      },
      {
        number: 2,
        actor: textpruefer,
        at: "9.12., 08:30",
        note: "Angabe des Restzuckers",
        text: `# Anrede

Wir schreiben „Sie“ und bleiben freundlich und knapp.

# Wein beschreiben

Erst Rebsorte und Lage, dann Geschmack. **Restzucker** steht immer in g/l, nie in Prozent.`,
      },
    ],
  },
  {
    id: "livegang",
    title: "Ablauf des Livegangs",
    type: "Checkliste",
    changed: "2026-12-11",
    versions: [
      {
        number: 1,
        actor: anna,
        at: "11.12., 09:30",
        note: "Dokument angelegt",
        text: `# Vorher

- Weiterleitungen geprüft
- Sicherung der alten Seite liegt vor

# Am Tag selbst

- Domain umstellen, nicht freitags
- Testbestellung mit Versand

# Danach

Alte Seite bleibt vier Wochen erreichbar.`,
      },
    ],
  },
];
