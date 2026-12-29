"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { setProjectAgent } from "@/lib/agents/places";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

/** Null: done. Else what to say. */
export async function offerAgentAction(
  projectId: string,
  agentId: string,
  offered: boolean,
): Promise<string | null> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const { status } = await setProjectAgent(actor, projectId, agentId, offered);
  refresh();
  if (status === "changed") return null;
  return status === "agent_not_found"
    ? "Der Agent darf hier nicht mehr bearbeiten."
    : "Dafür fehlt dir die Berechtigung.";
}
