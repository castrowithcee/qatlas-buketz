"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { restoreWorkspace } from "@/lib/workspaces";

export type RestoreAnswer =
  | { status: "restored" }
  | {
      status: "refused";
      message: string;
      /** It cannot be taken back any more, so asking again is pointless. */
      gone?: true;
      /** The second factor has to be set up first. */
      setup?: true;
    };

export async function restoreWorkspaceAction(
  workspaceId: string,
): Promise<RestoreAnswer> {
  const { status } = await restoreWorkspace(await headers(), workspaceId);
  switch (status) {
    case "restored":
      return { status };
    case "unauthenticated":
      redirect(SIGN_IN_PATH);
    case "expired":
    case "not_found":
      // The list still offers it.
      refresh();
      return {
        status: "refused",
        message:
          status === "expired"
            ? "Die Frist ist vorbei. Der Workspace lässt sich nicht mehr zurückholen."
            : "Diesen Workspace kannst du nicht mehr zurückholen.",
        gone: true,
      };
    case "totp_required":
      return {
        status: "refused",
        message: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
        setup: true,
      };
    case "token_not_allowed":
      return {
        status: "refused",
        message: "Das geht nur in deiner eigenen Sitzung.",
      };
  }
}
