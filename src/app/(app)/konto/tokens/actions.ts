"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  changeApiToken,
  createApiToken,
  revokeApiToken,
  type ChangeApiTokenResult,
  type CreateApiTokenResult,
  type RevokeApiTokenResult,
} from "@/lib/tokens";
import { changeConnection, endConnection } from "@/lib/assistants";
import type { TokenExpiry } from "@/lib/tokens/expiry";
import { gainKey } from "@/lib/tokens/gains";
import {
  TOKEN_AREAS,
  TOKEN_RIGHTS,
  type AccessInput,
  type TokenLevels,
  type TokenRightsHeld,
} from "@/lib/tokens/levels";
import { gainText } from "./words";

export type CreateTokenState =
  | {
      tone: "info";
      message: string;
      token: string;
      invalid?: undefined;
      entered?: undefined;
    }
  | {
      tone: "error";
      message: string;
      token?: undefined;
      /** Names of the limits the message is about, or "scope", "levels" or "expiry". */
      invalid?: string[];
      /** What stays in the form, by the names of its inputs without the empty ones. */
      entered: Record<string, string[]>;
    }
  | null;
/** Null: saved. */
export type ChangeTokenState = {
  message: string;
  /** As above. */
  invalid?: string[];
  entered: Record<string, string[]>;
  /** What the token may do in addition. Saved only with all of their keys as "confirmed". */
  gains?: { key: string; text: string }[];
} | null;
export type RevokeTokenState = {
  tone: "info" | "error";
  message: string;
} | null;

const DENIED = "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.";
const TOKEN_DENIED =
  "Tokens verwalten kannst du nur angemeldet in der App, nicht mit einem Token.";

const SAVE_MESSAGES: Record<
  Exclude<
    CreateApiTokenResult["status"] | ChangeApiTokenResult["status"],
    "created" | "changed" | "needs_confirmation"
  >,
  string
> = {
  unauthenticated: DENIED,
  token_not_allowed: TOKEN_DENIED,
  invalid_name:
    "Der Name ist leer, länger als 60 Zeichen oder enthält Steuerzeichen.",
  invalid_expiry: "Wähle ein Ablaufdatum, das heute ist oder später liegt.",
  invalid_levels: "Die Stufe eines Bereichs gibt es nicht. Lade die Seite neu.",
  no_access: "Gib dem Token in mindestens einem Bereich Zugriff.",
  invalid_limits:
    "Eine Grenze des Tokens ist keine zulässige Zahl. Gib ganze Zahlen ab 1 an oder lass das Feld leer.",
  invalid_scope:
    "Die Auswahl enthält einen Workspace, ein Projekt, einen Teamspace, eine Base oder einen persönlichen Bereich, zu denen du nicht mehr gehörst. Lade die Seite neu.",
  empty_scope:
    "Wähle mindestens einen Workspace oder Ort aus, oder ausdrücklich alle Workspaces.",
  mixed_scope:
    "Wähle entweder alle Workspaces oder einzelne Workspaces und Orte, nicht beides.",
  agent_not_found: "Den Agent gibt es nicht mehr. Lade die Seite neu.",
  limit_reached:
    "Es gibt schon zu viele aktive Tokens. Widerrufe zuerst eines.",
  not_found: "Das Token gibt es nicht.",
  already_revoked:
    "Das Token ist inzwischen widerrufen und lässt sich nicht mehr ändern. Lade die Seite neu.",
  version_conflict:
    "Das Token wurde inzwischen geändert, deine Änderung ist nicht gespeichert. Schließe das Formular und öffne es neu, um den neuen Stand zu sehen.",
};

const REVOKE_MESSAGES: Record<
  Exclude<RevokeApiTokenResult["status"], "revoked">,
  string
> = {
  unauthenticated: DENIED,
  token_not_allowed: TOKEN_DENIED,
  already_revoked: "Das Token war schon widerrufen.",
  not_found: "Das Token gibt es nicht.",
};

const CONNECTION_MESSAGES: Partial<typeof SAVE_MESSAGES> = {
  no_access: "Gib der Verbindung in mindestens einem Bereich Zugriff.",
  not_found: "Die Verbindung gibt es nicht.",
  already_revoked:
    "Die Verbindung ist inzwischen getrennt und lässt sich nicht mehr ändern. Lade die Seite neu.",
  version_conflict:
    "Die Verbindung wurde inzwischen geändert, deine Änderung ist nicht gespeichert. Schließe das Formular und öffne es neu, um den neuen Stand zu sehen.",
};

/** Empty: the value of the instance. */
function enteredLimit(form: FormData, name: string): number | null {
  const text = String(form.get(name) ?? "").trim();
  return text === "" ? null : Number(text);
}

/** resolveAccess refuses a level that does not exist, a missing one included. */
function enteredAccess(form: FormData): AccessInput {
  return {
    levels: Object.fromEntries(
      TOKEN_AREAS.map((area) => [area, String(form.get(`level.${area}`))]),
    ) as TokenLevels,
    rights: Object.fromEntries(
      TOKEN_RIGHTS.map((right) => [right, form.has(`right.${right}`)]),
    ) as TokenRightsHeld,
  };
}

/** Undefined: as it is, or the default of a new token. The operation refuses what is no choice. */
function enteredExpiry(form: FormData): TokenExpiry | undefined {
  const choice = form.get("expiry");
  if (choice === null || choice === "keep") return undefined;
  if (choice === "date") return { until: String(form.get("until") ?? "") };
  return String(choice) as TokenExpiry;
}

/** What both forms send. */
function readForm(form: FormData) {
  // The boxes stay ticked behind "all"; they are hidden then and do not count.
  const allWorkspaces = form.get("scope") === "all";
  const listed = (name: string) =>
    allWorkspaces ? [] : form.getAll(name).map(String);
  return {
    name: String(form.get("name") ?? ""),
    expiry: enteredExpiry(form),
    allWorkspaces,
    workspaceIds: listed("workspace"),
    projectIds: listed("project"),
    teamspaceIds: listed("teamspace"),
    baseIds: listed("base"),
    personalIds: listed("personal"),
    excludesPersonal: form.has("excludesPersonal"),
    limits: {
      requests: enteredLimit(form, "requests"),
      changes: enteredLimit(form, "changes"),
      concurrent: enteredLimit(form, "concurrent"),
    },
  };
}

function enteredIn(form: FormData): Record<string, string[]> {
  const entered: Record<string, string[]> = {};
  for (const [name, value] of form) {
    if (typeof value !== "string" || value === "" || name.startsWith("$")) {
      continue;
    }
    (entered[name] ??= []).push(value);
  }
  return entered;
}

function refusalOf(
  form: FormData,
  result:
    | Exclude<CreateApiTokenResult, { status: "created" }>
    | Exclude<
        ChangeApiTokenResult,
        { status: "changed" | "needs_confirmation" }
      >,
  messages: Partial<typeof SAVE_MESSAGES> = {},
) {
  const isBoth =
    form.get("scope") !== "all" &&
    form.has("excludesPersonal") &&
    form.has("personal");
  return {
    message:
      result.status === "invalid_scope" && isBoth
        ? "Du hast einen persönlichen Bereich ausgewählt und zugleich persönliche Bereiche ausgeschlossen. Nimm eines von beiden zurück."
        : (messages[result.status] ?? SAVE_MESSAGES[result.status]),
    invalid:
      result.status === "invalid_limits"
        ? result.limits
        : result.status.endsWith("_scope")
          ? ["scope"]
          : result.status === "no_access" || result.status === "invalid_levels"
            ? ["levels"]
            : // Only changing the end of a token that is over meets the limit at that field.
              result.status === "invalid_expiry" ||
                (result.status === "limit_reached" && form.has("tokenId"))
              ? ["expiry"]
              : undefined,
    entered: enteredIn(form),
  };
}

export async function createTokenAction(
  _previous: CreateTokenState,
  form: FormData,
): Promise<CreateTokenState> {
  const agentId = form.get("agentId");
  const result = await createApiToken(await headers(), {
    ...readForm(form),
    ...enteredAccess(form),
    agentId: agentId === null ? undefined : String(agentId),
  });
  if (result.status !== "created") {
    return { tone: "error", ...refusalOf(form, result) };
  }
  refresh();
  return {
    tone: "info",
    message: `Token „${result.summary.name}“ erzeugt. Kopiere es jetzt, es wird nicht noch einmal angezeigt.`,
    token: result.token,
  };
}

/** Of the form of a token or of a connection. */
const changeInput = (form: FormData) => ({
  ...readForm(form),
  // Only the form of a token that already only reads offers to keep that.
  ...(form.get("access") === "keep" ? { readOnly: true } : enteredAccess(form)),
  version: Number(form.get("version")),
  confirmed: form.getAll("confirmed").map(String),
});

function changed(
  form: FormData,
  result: ChangeApiTokenResult,
  thing = "das Token",
  messages: Partial<typeof SAVE_MESSAGES> = {},
): ChangeTokenState {
  if (result.status === "changed") {
    refresh();
    return null;
  }
  if (result.status === "needs_confirmation") {
    return {
      message: `${thing[0]!.toUpperCase()}${thing.slice(1)} bekäme mehr Rechte. Bestätige das zuerst.`,
      entered: enteredIn(form),
      gains: result.gains.map((gain) => ({
        key: gainKey(gain),
        text: gainText(gain, thing),
      })),
    };
  }
  // The form keeps what was entered, but the next one starts from the new state.
  if (result.status === "version_conflict") refresh();
  return refusalOf(form, result, messages);
}

export async function changeTokenAction(
  form: FormData,
): Promise<ChangeTokenState> {
  return changed(
    form,
    await changeApiToken(
      await headers(),
      String(form.get("tokenId") ?? ""),
      changeInput(form),
    ),
  );
}

export async function changeConnectionAction(
  form: FormData,
): Promise<ChangeTokenState> {
  const input = changeInput(form);
  return changed(
    form,
    await changeConnection(
      await headers(),
      String(form.get("tokenId") ?? ""),
      // Levels, which a connection always has.
      input as Parameters<typeof changeConnection>[2],
    ),
    "die Verbindung",
    CONNECTION_MESSAGES,
  );
}

export async function endConnectionAction(
  connectionId: string,
): Promise<RevokeTokenState> {
  const result = await endConnection(await headers(), connectionId);
  if (result.status === "revoked") {
    refresh();
    return { tone: "info", message: "Verbindung getrennt." };
  }
  return {
    tone: "error",
    message:
      result.status === "already_revoked"
        ? "Die Verbindung war schon getrennt."
        : result.status === "not_found"
          ? "Die Verbindung gibt es nicht."
          : REVOKE_MESSAGES[result.status],
  };
}

export async function revokeTokenAction(
  tokenId: string,
): Promise<RevokeTokenState> {
  const result = await revokeApiToken(await headers(), tokenId);
  if (result.status === "revoked") {
    refresh();
    return { tone: "info", message: "Das Token ist widerrufen." };
  }
  return { tone: "error", message: REVOKE_MESSAGES[result.status] };
}
