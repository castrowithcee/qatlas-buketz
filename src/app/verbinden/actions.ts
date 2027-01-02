"use server";

import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { approveConnection, denyConnection } from "@/lib/assistants";
import { errorFields, log } from "@/lib/log";
import {
  TOKEN_AREAS,
  COMMON_RIGHTS,
  type TokenLevels,
  type TokenRightsHeld,
} from "@/lib/tokens/levels";
import { enteredChat } from "../(app)/konto/tokens/form-values";
import { REFUSALS } from "./words";

/** `url`: where the browser has to go now, at the assistant. */
export type ConnectState =
  { url: string } | { message: string; signedOut?: boolean };

const refused = (status: keyof typeof REFUSALS): ConnectState => ({
  message: REFUSALS[status],
  signedOut: status === "unauthenticated",
});

export async function approveAction(
  query: string,
  form: FormData,
): Promise<ConnectState> {
  const result = await approveConnection(await headers(), query, {
    name: String(form.get("name") ?? ""),
    levels: Object.fromEntries(
      TOKEN_AREAS.map((area) => [area, String(form.get(`level.${area}`))]),
    ) as TokenLevels,
    chat: enteredChat(form),
    rights: Object.fromEntries(
      COMMON_RIGHTS.map((right) => [right, form.has(`right.${right}`)]),
    ) as Omit<TokenRightsHeld, "automate">,
    workspaceIds: form.getAll("workspace").map(String),
    projectIds: [],
    teamspaceIds: [],
    baseIds: [],
    excludesPersonal: !form.has("personal"),
  });
  if (result.status === "invalid_name") {
    const t = await getTranslations("connections");
    return { message: t("invalidName") };
  }
  return result.status === "connected"
    ? { url: result.url }
    : refused(result.status);
}

export async function denyAction(query: string): Promise<ConnectState> {
  try {
    const result = await denyConnection(await headers(), query);
    return result.status === "denied"
      ? { url: result.url }
      : refused(result.status);
  } catch (error) {
    log("warn", "assistant not told of the refusal", errorFields(error));
    return refused("failed");
  }
}
