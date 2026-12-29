"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  createApiToken,
  revokeApiToken,
  type CreateApiTokenResult,
  type RevokeApiTokenResult,
} from "@/lib/tokens";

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
      /** Names of the limits the message is about, or "scope". */
      invalid?: string[];
      /** What stays in the form, by the names of its inputs without the empty ones. */
      entered: Record<string, string[]>;
    }
  | null;
export type RevokeTokenState = {
  tone: "info" | "error";
  message: string;
} | null;

const DENIED = "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.";
const TOKEN_DENIED =
  "Tokens verwalten kannst du nur angemeldet in der App, nicht mit einem Token.";

const CREATE_MESSAGES: Record<
  Exclude<CreateApiTokenResult["status"], "created">,
  string
> = {
  unauthenticated: DENIED,
  token_not_allowed: TOKEN_DENIED,
  invalid_name:
    "Der Name ist leer, länger als 60 Zeichen oder enthält Steuerzeichen.",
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

/** Empty: the value of the instance. */
function enteredLimit(form: FormData, name: string): number | null {
  const text = String(form.get(name) ?? "").trim();
  return text === "" ? null : Number(text);
}

export async function createTokenAction(
  _previous: CreateTokenState,
  form: FormData,
): Promise<CreateTokenState> {
  // The boxes stay ticked behind "all"; they are hidden then and do not count.
  const allWorkspaces = form.get("scope") === "all";
  const listed = (name: string) =>
    allWorkspaces ? [] : form.getAll(name).map(String);
  const agentId = form.get("agentId");
  const result = await createApiToken(await headers(), {
    name: String(form.get("name") ?? ""),
    agentId: agentId === null ? undefined : String(agentId),
    readOnly: form.has("readOnly"),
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
  });
  if (result.status !== "created") {
    const isBoth =
      !allWorkspaces && form.has("excludesPersonal") && form.has("personal");
    const entered: Record<string, string[]> = {};
    for (const [name, value] of form) {
      if (typeof value !== "string" || value === "" || name.startsWith("$")) {
        continue;
      }
      (entered[name] ??= []).push(value);
    }
    return {
      tone: "error",
      message:
        result.status === "invalid_scope" && isBoth
          ? "Du hast einen persönlichen Bereich ausgewählt und zugleich persönliche Bereiche ausgeschlossen. Nimm eines von beiden zurück."
          : CREATE_MESSAGES[result.status],
      invalid:
        result.status === "invalid_limits"
          ? result.limits
          : result.status.endsWith("_scope")
            ? ["scope"]
            : undefined,
      entered,
    };
  }
  refresh();
  return {
    tone: "info",
    message: `Token „${result.summary.name}“ erzeugt. Kopiere es jetzt, es wird nicht noch einmal angezeigt.`,
    token: result.token,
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
