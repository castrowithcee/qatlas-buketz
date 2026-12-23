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
  | { tone: "info"; message: string; token: string }
  | { tone: "error"; message: string; token?: undefined }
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
  invalid_limits: "Eine Grenze des Tokens ist keine zulässige Zahl.",
  invalid_scope:
    "Die Auswahl enthält einen Workspace, ein Projekt, einen Teamspace oder eine Base, zu denen du nicht mehr gehörst. Lade die Seite neu.",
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

export async function createTokenAction(
  _previous: CreateTokenState,
  form: FormData,
): Promise<CreateTokenState> {
  const result = await createApiToken(await headers(), {
    name: String(form.get("name") ?? ""),
    readOnly: form.has("readOnly"),
    workspaceIds: form.getAll("workspace").map(String),
    projectIds: form.getAll("project").map(String),
    teamspaceIds: form.getAll("teamspace").map(String),
    baseIds: form.getAll("base").map(String),
  });
  if (result.status !== "created") {
    return { tone: "error", message: CREATE_MESSAGES[result.status] };
  }
  refresh();
  return {
    tone: "info",
    message: `Token „${result.summary.name}“ erzeugt. Kopiere es jetzt, es wird nicht noch einmal angezeigt.`,
    token: result.token,
  };
}

export async function revokeTokenAction(
  _previous: RevokeTokenState,
  form: FormData,
): Promise<RevokeTokenState> {
  const result = await revokeApiToken(
    await headers(),
    String(form.get("tokenId") ?? ""),
  );
  if (result.status === "revoked") {
    refresh();
    return { tone: "info", message: "Das Token ist widerrufen." };
  }
  return { tone: "error", message: REVOKE_MESSAGES[result.status] };
}
