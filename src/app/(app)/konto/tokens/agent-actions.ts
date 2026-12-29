"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  changeAgent,
  createAgent,
  deleteAgent,
  type ChangeAgentResult,
  type CreateAgentResult,
} from "@/lib/agents";

/** Null: saved. */
export type SaveAgentState = {
  message: string;
  /** What stays in the form, by the names of its inputs. */
  entered: Record<string, string[]>;
} | null;
export type DeleteAgentState = { tone: "info" | "error"; message: string };

const DENIED = "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.";
const TOKEN_DENIED =
  "Agents verwalten kannst du nur angemeldet in der App, nicht mit einem Token.";
const GONE = "Den Agent gibt es nicht mehr. Lade die Seite neu.";

const SAVE_MESSAGES: Record<
  Exclude<
    CreateAgentResult["status"] | ChangeAgentResult["status"],
    "created" | "changed"
  >,
  string
> = {
  unauthenticated: DENIED,
  token_not_allowed: TOKEN_DENIED,
  invalid_name:
    "Der Name ist leer, länger als 60 Zeichen oder enthält Steuerzeichen.",
  invalid_description:
    "Die Rolle ist länger als 200 Zeichen oder enthält Steuerzeichen.",
  name_taken: "Du hast schon einen Agent mit diesem Namen.",
  limit_reached: "Du hast schon zu viele Agents. Lösche zuerst einen.",
  not_found: GONE,
};

/** Without an agentId a new agent. */
export async function saveAgentAction(form: FormData): Promise<SaveAgentState> {
  const agentId = String(form.get("agentId") ?? "");
  const input = {
    name: String(form.get("name") ?? ""),
    description: String(form.get("description") ?? ""),
  };
  const result = agentId
    ? await changeAgent(await headers(), agentId, input)
    : await createAgent(await headers(), input);
  if (result.status === "created" || result.status === "changed") {
    refresh();
    return null;
  }
  return {
    message: SAVE_MESSAGES[result.status],
    entered: { name: [input.name], description: [input.description] },
  };
}

export async function deleteAgentAction(
  agentId: string,
): Promise<DeleteAgentState> {
  const { status } = await deleteAgent(await headers(), agentId);
  if (status === "deleted") {
    refresh();
    return {
      tone: "info",
      message: "Der Agent ist gelöscht, seine Tokens sind widerrufen.",
    };
  }
  return {
    tone: "error",
    message: {
      unauthenticated: DENIED,
      token_not_allowed: TOKEN_DENIED,
      not_found: GONE,
    }[status],
  };
}
