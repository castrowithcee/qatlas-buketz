"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  changeAgentToken,
  createAgentToken,
  revokeAgentToken,
  type AgentTokenInput,
  type ChangeAgentTokenResult,
  type CreateAgentTokenResult,
  type RevokeAgentTokenResult,
} from "@/lib/agents/workspace-tokens";
import {
  changeWorkspaceAgent,
  createWorkspaceAgent,
  deleteWorkspaceAgent,
  type ChangeWorkspaceAgentResult,
  type CreateWorkspaceAgentResult,
  type DeleteWorkspaceAgentResult,
} from "@/lib/agents/workspace";
import { gainKey } from "@/lib/tokens/gains";
import {
  enteredAccess,
  enteredExpiry,
  enteredIn,
  enteredLimits,
} from "../../../../konto/tokens/form-values";
import { gainText } from "../../../../konto/tokens/words";

export type Notice = { tone: "info" | "error"; message: string };
type Entered = Record<string, string[]>;

/** Null: saved. */
export type SaveState = { message: string; entered: Entered } | null;

export type TokenState =
  | { token: string; message: string }
  | {
      token?: undefined;
      message: string;
      invalid?: string[];
      entered: Entered;
      gains?: { key: string; text: string }[];
    }
  | null;

const REFUSALS = {
  unauthenticated: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  token_not_allowed:
    "Agents verwalten kannst du nur angemeldet in der App, nicht mit einem Token.",
};

const GONE = "Den Agent gibt es nicht mehr. Lade die Seite neu.";

const SAVE_MESSAGES: Record<
  Exclude<
    CreateWorkspaceAgentResult["status"] | ChangeWorkspaceAgentResult["status"],
    "created" | "changed"
  >,
  string
> = {
  ...REFUSALS,
  invalid_name:
    "Der Name ist leer, länger als 60 Zeichen oder enthält Steuerzeichen.",
  invalid_description:
    "Die Rolle ist länger als 200 Zeichen oder enthält Steuerzeichen.",
  unknown_person: "Die Person ist nicht mehr im Workspace. Wähle eine andere.",
  name_taken: "Einen Agent mit diesem Namen gibt es hier schon.",
  limit_reached: "Es gibt schon zu viele Agents. Lösche zuerst einen.",
  not_found: GONE,
};

/** Without an agentId a new agent. */
export async function saveAgentAction(form: FormData): Promise<SaveState> {
  const workspaceId = String(form.get("workspaceId") ?? "");
  const agentId = String(form.get("agentId") ?? "");
  const responsibleId = String(form.get("responsibleId") ?? "");
  const input = {
    name: String(form.get("name") ?? ""),
    description: String(form.get("description") ?? ""),
  };
  // Only an agent that lost the responsible person offers "Niemand".
  if (agentId && !responsibleId) {
    return {
      message: "Wähle eine verantwortliche Person.",
      entered: enteredIn(form),
    };
  }
  const result = agentId
    ? await changeWorkspaceAgent(await headers(), workspaceId, agentId, {
        ...input,
        responsibleId,
      })
    : await createWorkspaceAgent(await headers(), workspaceId, {
        ...input,
        responsibleId,
      });
  if (result.status === "created" || result.status === "changed") {
    refresh();
    return null;
  }
  return {
    message: SAVE_MESSAGES[result.status],
    entered: enteredIn(form),
  };
}

export async function deleteAgentAction(
  workspaceId: string,
  agentId: string,
): Promise<Notice> {
  const { status }: DeleteWorkspaceAgentResult = await deleteWorkspaceAgent(
    await headers(),
    workspaceId,
    agentId,
  );
  if (status === "deleted") {
    refresh();
    return {
      tone: "info",
      message: "Der Agent ist gelöscht, seine Tokens sind widerrufen.",
    };
  }
  return {
    tone: "error",
    message: status === "not_found" ? GONE : REFUSALS[status],
  };
}

const TOKEN_MESSAGES: Record<
  Exclude<
    CreateAgentTokenResult["status"] | ChangeAgentTokenResult["status"],
    "created" | "changed" | "needs_confirmation"
  >,
  string
> = {
  ...REFUSALS,
  invalid_name:
    "Der Name ist leer, länger als 60 Zeichen oder enthält Steuerzeichen.",
  invalid_expiry: "Wähle ein Ablaufdatum, das heute ist oder später liegt.",
  invalid_levels: "Die Stufe eines Bereichs gibt es nicht. Lade die Seite neu.",
  no_access: "Gib dem Token in mindestens einem Bereich Zugriff.",
  invalid_limits:
    "Eine Grenze des Tokens ist keine zulässige Zahl. Gib ganze Zahlen ab 1 an oder lass das Feld leer.",
  invalid_scope:
    "Die Auswahl enthält einen Ort, an dem der Agent keine Rolle mehr hat. Lade die Seite neu.",
  beyond_rights:
    "An einem Ort darfst du oder wer das Token erstellt hat weniger als der Agent. Wähle den Ort ab oder bitte einen Owner um ein neues Token. Für den Chat muss außerdem noch im Workspace sein, wer das Token erstellt hat.",
  agent_not_found: GONE,
  limit_reached:
    "Es gibt schon zu viele aktive Tokens. Widerrufe zuerst eines.",
  not_found: "Das Token gibt es nicht.",
  version_conflict:
    "Das Token wurde inzwischen geändert, deine Änderung ist nicht gespeichert. Schließe das Formular und öffne es neu.",
};

function readToken(form: FormData): AgentTokenInput {
  return {
    name: String(form.get("name") ?? ""),
    expiry: enteredExpiry(form),
    ...enteredAccess(form),
    // The boxes stay ticked behind "all"; they are hidden then and do not count.
    placeIds:
      form.get("scope") === "all" ? null : form.getAll("place").map(String),
    limits: enteredLimits(form),
  };
}

const refusalOf = (
  form: FormData,
  status: keyof typeof TOKEN_MESSAGES,
  invalid?: string[],
) => ({
  message: TOKEN_MESSAGES[status],
  invalid:
    invalid ??
    (status === "invalid_scope" || status === "beyond_rights"
      ? ["scope"]
      : status === "no_access" || status === "invalid_levels"
        ? ["levels"]
        : status === "invalid_expiry" ||
            (status === "limit_reached" && form.has("tokenId"))
          ? ["expiry"]
          : undefined),
  entered: enteredIn(form),
});

export async function createTokenAction(
  _previous: TokenState,
  form: FormData,
): Promise<TokenState> {
  const result = await createAgentToken(
    await headers(),
    String(form.get("workspaceId") ?? ""),
    String(form.get("agentId") ?? ""),
    readToken(form),
  );
  if (result.status !== "created") {
    return refusalOf(
      form,
      result.status,
      "limits" in result ? result.limits : undefined,
    );
  }
  refresh();
  return {
    token: result.token,
    message: `Token „${result.summary.name}“ erzeugt. Kopiere es jetzt, es wird nicht noch einmal angezeigt.`,
  };
}

/** Null: saved. */
export async function changeTokenAction(form: FormData): Promise<TokenState> {
  const result = await changeAgentToken(
    await headers(),
    String(form.get("workspaceId") ?? ""),
    String(form.get("agentId") ?? ""),
    String(form.get("tokenId") ?? ""),
    {
      ...readToken(form),
      version: Number(form.get("version")),
      confirmed: form.getAll("confirmed").map(String),
    },
  );
  if (result.status === "changed") {
    refresh();
    return null;
  }
  if (result.status === "needs_confirmation") {
    return {
      message: "Das Token bekäme mehr Rechte. Bestätige das zuerst.",
      entered: enteredIn(form),
      gains: result.gains.map((gain) => ({
        key: gainKey(gain),
        text: gainText(gain),
      })),
    };
  }
  if (result.status === "version_conflict") refresh();
  return refusalOf(
    form,
    result.status,
    "limits" in result ? result.limits : undefined,
  );
}

export async function revokeTokenAction(
  workspaceId: string,
  agentId: string,
  tokenId: string,
): Promise<Notice> {
  const { status }: RevokeAgentTokenResult = await revokeAgentToken(
    await headers(),
    workspaceId,
    agentId,
    tokenId,
  );
  if (status === "revoked") {
    refresh();
    return { tone: "info", message: "Das Token ist widerrufen." };
  }
  return {
    tone: "error",
    message:
      status === "not_found"
        ? "Das Token gibt es nicht."
        : status === "agent_not_found"
          ? GONE
          : REFUSALS[status],
  };
}
