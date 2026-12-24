"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { discardPersonalExport, startPersonalExport } from "@/lib/export";

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function startExportAction(form: FormData): Promise<void> {
  const result = await startPersonalExport(
    await actor(),
    String(form.get("workspaceId") ?? ""),
  );
  if (result.status === "not_found") notFound();
  // Also when one is running already: the page then shows it.
  refresh();
}

/** Cancels an export that is being made, or deletes a finished one. */
export async function discardExportAction(form: FormData): Promise<void> {
  await discardPersonalExport(
    await actor(),
    String(form.get("workspaceId") ?? ""),
  );
  refresh();
}
