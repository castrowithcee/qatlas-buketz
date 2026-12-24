"use server";

import { actor } from "@/app/_ui/field-actions";
import { getButtonRun, pressButton, type ButtonRef } from "@/lib/automations";

/** The id of the run that the press queued or joined. */
export async function pressButtonAction(
  button: ButtonRef,
): Promise<
  | { status: "pressed"; runId: string }
  | { status: "not_found" | "forbidden" | "unavailable" }
> {
  const result = await pressButton(await actor(), button);
  return result.status === "pressed"
    ? { status: result.status, runId: result.run.id }
    : { status: result.status };
}

export async function buttonRunAction(button: ButtonRef, runId: string) {
  return getButtonRun(await actor(), button, runId);
}
