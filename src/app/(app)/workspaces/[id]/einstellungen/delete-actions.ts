"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { waitText } from "@/lib/rate-limit/wait";
import { deleteWorkspace } from "@/lib/workspaces";

export type DeleteAnswer =
  | { status: "deleted" }
  | {
      status: "refused";
      /** The input it is about; null for none. */
      field: "name" | "code" | null;
      message: string;
      /** The second factor has to be set up first. */
      setup?: true;
    };

const refused = (
  message: string,
  field: "name" | "code" | null = null,
): DeleteAnswer => ({ status: "refused", field, message });

export async function deleteWorkspaceAction(
  workspaceId: string,
  input: { name: string; code: string },
): Promise<DeleteAnswer> {
  const result = await deleteWorkspace(await headers(), workspaceId, {
    name: String(input.name),
    code: String(input.code).replace(/\s/g, ""),
  });
  switch (result.status) {
    case "deleted":
      return { status: "deleted" };
    case "unauthenticated":
      redirect(SIGN_IN_PATH);
    case "name_mismatch":
      return refused(
        "Der Name stimmt nicht. Er muss genau so geschrieben sein, auch in Groß- und Kleinschreibung.",
        "name",
      );
    case "wrong_code":
      return refused(
        "Der Code stimmt nicht oder wurde schon benutzt. Warte auf den nächsten und versuche es erneut.",
        "code",
      );
    case "too_many_attempts":
      return refused(
        `Zu viele Versuche. Bitte warte ${waitText(result.retryAfter)} und versuche es dann erneut.`,
        "code",
      );
    case "totp_required":
      return {
        status: "refused",
        field: null,
        message: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
        setup: true,
      };
    case "not_found":
      return refused("Diesen Workspace gibt es nicht.");
    case "forbidden":
      return refused("Dafür fehlt dir die Berechtigung.");
    case "token_not_allowed":
      return refused("Das geht nur in deiner eigenen Sitzung.");
  }
}
