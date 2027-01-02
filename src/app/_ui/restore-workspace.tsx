"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TOTP_SETUP_PATH, workspaceProjectsPath } from "@/lib/auth/routes";
import { Button } from "./button";
import type { DeletedPlace } from "./deleted-workspaces";
import { FormSheet } from "./form-sheet";
import {
  restoreWorkspaceAction,
  type RestoreAnswer,
} from "./restore-workspace-actions";

const NO_ANSWER: RestoreAnswer = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
};

function RestoreSheet({
  workspace,
  onClose,
  onRestored,
}: {
  workspace: DeletedPlace;
  onClose: () => void;
  onRestored: (() => void) | undefined;
}) {
  const router = useRouter();
  const [refusal, setRefusal] =
    useState<Extract<RestoreAnswer, { status: "refused" }>>();

  async function send() {
    setRefusal(undefined);
    const answer = await restoreWorkspaceAction(workspace.id).catch(
      () => NO_ANSWER,
    );
    if (answer.status === "refused") return setRefusal(answer);
    onClose();
    onRestored?.();
    // Not a full load, which WebKit takes back when the frame refreshes for the workspace meanwhile.
    router.push(workspaceProjectsPath(workspace.id));
    // The frame does not list it yet.
    router.refresh();
  }

  return (
    <FormSheet
      title={`„${workspace.name}“ zurückholen?`}
      submit={refusal?.gone ? null : "Zurückholen"}
      error={refusal?.message}
      onClose={onClose}
      onSend={send}
    >
      {refusal?.setup && (
        <Link
          href={TOTP_SETUP_PATH}
          className="min-h-target inline-flex items-center underline"
        >
          Zwei-Faktor-Anmeldung einrichten
        </Link>
      )}
      {!refusal?.gone && (
        <p className="wrap-anywhere">
          Alle Mitglieder und Gäste haben dann wieder Zugang. Tokens, Webhooks
          und öffentliche Links gelten wieder.
        </p>
      )}
    </FormSheet>
  );
}

/** Holds the question apart from the list, which may lose the workspace while it is open. */
export function useRestoreWorkspace(onRestored?: () => void) {
  const [asked, setAsked] = useState<DeletedPlace | null>(null);
  return {
    ask: setAsked,
    sheet: asked && (
      <RestoreSheet
        workspace={asked}
        onClose={() => setAsked(null)}
        onRestored={onRestored}
      />
    ),
  };
}

/** The deleted workspaces as rows. Keep it rendered when there are none, see useRestoreWorkspace. */
export function DeletedWorkspaceList({
  workspaces,
  onRestored,
}: {
  workspaces: DeletedPlace[];
  /** Before the workspace opens. */
  onRestored?: () => void;
}) {
  const { ask, sheet } = useRestoreWorkspace(onRestored);
  const t = useTranslations("frame");
  return (
    <>
      {workspaces.length > 0 && (
        <section aria-label={t("deletedWorkspaces")}>
          <h3 className="text-faint px-3 pt-2 pb-1 text-sm">{t("deleted")}</h3>
          <ul>
            {workspaces.map((workspace) => (
              <li
                key={workspace.id}
                className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1"
              >
                <span className="flex min-w-0 flex-1 basis-40 flex-col">
                  <span className="wrap-anywhere">{workspace.name}</span>
                  <span className="text-muted text-sm">
                    {t(`remaining.${workspace.left.unit}`, {
                      count: workspace.left.count,
                    })}
                  </span>
                </span>
                <Button
                  aria-haspopup="dialog"
                  aria-label={t("restoreNamed", { name: workspace.name })}
                  onClick={() => ask(workspace)}
                >
                  {t("restore")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sheet}
    </>
  );
}
