"use server";

import { refresh } from "next/cache";
import { BASE_PROTECTED } from "./base-locked";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { changeBase, getBase, type Base, type BaseChange } from "@/lib/bases";
import {
  changeProject,
  getProject,
  PROJECT_HISTORY_ACCESS,
  PROJECT_LINK_LABEL_MAX_LENGTH,
  PROJECT_LINK_URL_MAX_LENGTH,
  PROJECT_LINKS_MAX,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_SHARING,
  type Project,
  type ProjectChange,
  type ProjectDetail,
} from "@/lib/projects";
import {
  changeTeamspace,
  getTeamspace,
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  type Teamspace,
  type TeamspaceChange,
} from "@/lib/teamspaces";
import { linksText, parseLinks } from "./link-text";

// The settings of places, each saved on its own. A value is the text of its input,
// "" for none, links as JSON. A new setting is an entry in one of the lists.

type Setting<Place, Change> = {
  read: (place: Place) => string;
  /** Null for a text that no input offers. */
  change: (value: string) => Omit<Change, "version"> | null;
};

const PROJECT_SETTINGS = {
  name: { read: (p) => p.name, change: (name) => ({ name }) },
  code: { read: (p) => p.code, change: (code) => ({ code }) },
  hidesShortIds: {
    read: (p) => String(p.hidesShortIds),
    change: (value) =>
      value === "true" || value === "false"
        ? { hidesShortIds: value === "true" }
        : null,
  },
  description: {
    read: (p) => p.description,
    change: (description) => ({ description }),
  },
  statusId: {
    read: (p) => p.statusId ?? "",
    change: (id) => ({ statusId: id || null }),
  },
  leadId: {
    read: (p) => p.leadId ?? "",
    change: (id) => ({ leadId: id || null }),
  },
  startDate: {
    read: (p) => p.startDate ?? "",
    change: (date) => ({ startDate: date || null }),
  },
  targetDate: {
    read: (p) => p.targetDate ?? "",
    change: (date) => ({ targetDate: date || null }),
  },
  webLinks: {
    read: (p) => linksText(p.webLinks),
    change: (text) => {
      const webLinks = parseLinks(text);
      return webLinks && { webLinks };
    },
  },
  sharing: {
    read: (p) => p.sharing ?? "",
    change: (value) => {
      const sharing = PROJECT_SHARING.find((entry) => entry === value);
      return sharing ? { sharing } : null;
    },
  },
  historyAccess: {
    read: (p) => p.historyAccess ?? "",
    change: (value) => {
      const historyAccess = PROJECT_HISTORY_ACCESS.find(
        (entry) => entry === value,
      );
      return historyAccess ? { historyAccess } : null;
    },
  },
  responsibleGroupId: {
    read: (p) => p.responsibleGroup?.id ?? "",
    change: (id) => ({ responsibleGroupId: id || null }),
  },
} satisfies Record<string, Setting<Project, ProjectChange>>;

const TEAMSPACE_SETTINGS = {
  name: { read: (t) => t.name, change: (name) => ({ name }) },
  description: {
    read: (t) => t.description,
    change: (description) => ({ description }),
  },
  responsibleGroupId: {
    read: (t) => t.responsibleGroup?.id ?? "",
    change: (id) => ({ responsibleGroupId: id || null }),
  },
} satisfies Record<string, Setting<Teamspace, TeamspaceChange>>;

const BASE_SETTINGS = {
  name: { read: (b) => b.name, change: (name) => ({ name }) },
  description: {
    read: (b) => b.description,
    change: (description) => ({ description }),
  },
  responsibleGroupId: {
    read: (b) => b.responsibleGroup?.id ?? "",
    change: (id) => ({ responsibleGroupId: id || null }),
  },
  timeZone: { read: (b) => b.timeZone, change: (timeZone) => ({ timeZone }) },
} satisfies Record<string, Setting<Base, BaseChange>>;

export type SettingName =
  | keyof typeof PROJECT_SETTINGS
  | keyof typeof TEAMSPACE_SETTINGS
  | keyof typeof BASE_SETTINGS;

export type SettingAnswer =
  | { status: "saved"; value: string; version: number }
  | {
      status: "refused";
      message: string;
      entered: string;
      /** What somebody else stored meanwhile. */
      current?: string;
    };

const KEEP = "Deine Eingabe ist noch da, aber nicht gespeichert.";
const INVALID = "Diese Angabe ist ungültig. Wähle eine andere.";
const DETAILS: Record<ProjectDetail, string> = {
  statusId: INVALID,
  leadId: INVALID,
  startDate: "Der Beginn ist kein gültiges Datum.",
  targetDate: "Der Zieltermin ist kein gültiges Datum.",
  color: INVALID,
  description: "Die Beschreibung ist zu lang oder enthält ungültige Zeichen.",
  webLinks: `Jeder Link braucht eine Bezeichnung (höchstens ${PROJECT_LINK_LABEL_MAX_LENGTH} Zeichen) und eine Adresse mit http:// oder https:// (höchstens ${PROJECT_LINK_URL_MAX_LENGTH} Zeichen). Höchstens ${PROJECT_LINKS_MAX} Links.`,
};
const REFUSALS = {
  invalid: INVALID,
  not_found: `Diesen Ort siehst du nicht mehr. ${KEEP}`,
  forbidden: `Dafür fehlt dir die Berechtigung. ${KEEP}`,
  // Only a base.
  locked: `${BASE_PROTECTED.locked} ${KEEP}`,
  restricted: `${BASE_PROTECTED.restricted} ${KEEP}`,
  invalid_name: `Der Name ist leer oder länger als ${PROJECT_NAME_MAX_LENGTH} Zeichen.`,
  invalid_code:
    "Das Kürzel braucht zwei bis sechs Buchstaben von A bis Z oder Ziffern.",
  code_unavailable: "Dieses Kürzel ist nicht verfügbar. Wähle ein anderes.",
  invalid_description: `Die Beschreibung ist länger als ${TEAMSPACE_DESCRIPTION_MAX_LENGTH} Zeichen.`,
  invalid_status:
    "Diesen Status kannst du nicht mehr wählen. Wähle einen anderen oder keinen.",
  invalid_lead:
    "Diese Person ist kein Projektmitglied mehr. Wähle eine andere Leitung oder keine.",
  invalid_time_zone: INVALID,
  invalid_period: "Der Zieltermin liegt vor dem Beginn.",
  unknown_group:
    "Diese Gruppe hat hier keine Rolle mehr. Lade die Seite neu und wähle erneut.",
  role_not_assignable:
    "Dafür brauchst du alle Rechte, die die Leitung und die Rolle der Gruppe hier haben. Wähle eine andere Gruppe oder bitte einen Owner darum.",
  last_manager:
    "Ohne die Leitung der bisherigen Gruppe hätte hier niemand das Verwaltungsrecht. Gib zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
};

/** What saving a setting needs to know of a kind of place. */
type Kind<Place, Change> = {
  settings: Record<string, Setting<Place, Change>>;
  read: (who: Actor, id: string) => Promise<Place | null>;
  change: (
    who: Actor,
    id: string,
    change: Change,
  ) => Promise<
    | { status: "changed"; place: Place }
    | { status: keyof typeof REFUSALS | "version_conflict" }
    | { status: "invalid_detail"; field: ProjectDetail }
  >;
};

const PROJECT: Kind<Project, ProjectChange> = {
  settings: PROJECT_SETTINGS,
  read: getProject,
  async change(...input) {
    const result = await changeProject(...input);
    return result.status === "changed"
      ? { status: "changed", place: result.project }
      : result;
  },
};
const TEAMSPACE: Kind<Teamspace, TeamspaceChange> = {
  settings: TEAMSPACE_SETTINGS,
  read: getTeamspace,
  async change(...input) {
    const result = await changeTeamspace(...input);
    return result.status === "changed"
      ? { status: "changed", place: result.teamspace }
      : result;
  },
};

const BASE: Kind<Base, BaseChange> = {
  settings: BASE_SETTINGS,
  read: getBase,
  async change(...input) {
    const result = await changeBase(...input);
    return result.status === "changed"
      ? { status: "changed", place: result.base }
      : result;
  },
};

const ATTEMPTS = 3;

async function save<
  Place extends { version: number },
  Change extends { version: number },
>(
  kind: Kind<Place, Change>,
  who: Actor,
  id: string,
  name: string,
  value: string,
  base: string,
): Promise<SettingAnswer> {
  const refused = (message: string, current?: string): SettingAnswer => ({
    status: "refused",
    message,
    entered: value,
    current,
  });
  const setting = Object.hasOwn(kind.settings, name)
    ? kind.settings[name]
    : undefined;
  const wanted = setting?.change(value);
  if (!setting || !wanted) return refused(INVALID);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const place = await kind.read(who, id);
    if (!place) return refused(REFUSALS.not_found);
    const current = setting.read(place);
    const { version } = place;
    if (value === current) {
      if (value !== base) refresh();
      return { status: "saved", value, version };
    }
    if (current !== base) {
      refresh();
      return refused(
        "Diese Angabe wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.",
        current,
      );
    }
    const result = await kind.change(who, id, { ...wanted, version } as Change);
    if (result.status === "version_conflict") continue;
    if (result.status === "changed") {
      refresh();
      return {
        status: "saved",
        value: setting.read(result.place),
        version: result.place.version,
      };
    }
    if (result.status === "invalid_detail") {
      return refused(DETAILS[result.field]);
    }
    return refused(REFUSALS[result.status]);
  }
  return refused(
    `Hier wird gerade viel geändert. ${KEEP} Sende sie gleich noch einmal.`,
  );
}

/** Saves one setting, unless somebody else changed the same one since it was shown as `base`. */
export async function saveSettingAction(
  _previous: SettingAnswer | null,
  form: FormData,
): Promise<SettingAnswer> {
  // A browser sends line breaks as CRLF.
  const text = (name: string) =>
    String(form.get(name) ?? "").replace(/\r\n?/g, "\n");
  const name = text("setting");
  const value =
    name === "webLinks" ? withNewLink(text("value"), form) : text("value");
  const who = await getSessionActor(await headers());
  if (!who) {
    return {
      status: "refused",
      message: `Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an. ${KEEP}`,
      entered: value,
    };
  }
  const rest = [name, value, text("base")] as const;
  return form.has("projectId")
    ? save(PROJECT, who, text("projectId"), ...rest)
    : form.has("baseId")
      ? save(BASE, who, text("baseId"), ...rest)
      : save(TEAMSPACE, who, text("teamspaceId"), ...rest);
}

/** Without JavaScript the inputs of a new link arrive beside the links there are. */
function withNewLink(links: string, form: FormData): string {
  const label = String(form.get("linkLabel") ?? "");
  const url = String(form.get("linkUrl") ?? "");
  const before = parseLinks(links);
  return before && (label || url)
    ? linksText([...before, { label: label.trim(), url: url.trim() }])
    : links;
}
