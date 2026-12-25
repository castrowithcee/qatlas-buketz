"use client";

import { useState } from "react";
import type { AppGrant, AppLevel } from "@/lib/apps";
import { APP_LEVELS } from "@/lib/apps/levels";
import { baseAppPath } from "@/lib/auth/routes";
import { Button } from "../button";
import { holderName } from "../ending-shares";
import { Notice } from "../form";
import { flatList } from "../property";
import {
  HolderForm,
  HolderRow,
  HolderSign,
  SHARE_DETAIL,
  SHARE_ROW,
  SharingNotice,
  SharingSheet,
  useSharing,
} from "../share-parts";
import {
  changeAppAccessAction,
  endAppAccessAction,
  giveAppAccessAction,
  loadAppAccessAction,
  type AppAccessList,
} from "./access-actions";

const LEVEL_NAMES: Record<AppLevel, string> = {
  view: "Ansehen",
  edit: "Bearbeiten",
};
const LEVELS = APP_LEVELS.map((id) => ({ id, name: LEVEL_NAMES[id] }));
const LIMIT = 100;

/** Who uses an app without a right in its base, and giving that to more people and groups. */
export function AppAccessSheet({
  workspaceId,
  baseId,
  app,
  onClose,
}: {
  workspaceId: string;
  baseId: string;
  app: { id: string; name: string };
  onClose: () => void;
}) {
  const [limit, setLimit] = useState(LIMIT);
  const target = { baseId, appId: app.id, limit };
  const sharing = useSharing<AppAccessList, AppLevel>(() =>
    loadAppAccessAction(target),
  );
  const { list, run } = sharing;
  const known = ({ id, version }: AppGrant) => ({
    ...target,
    grantId: id,
    version,
  });
  const give = (who: string, level: string) =>
    run(() =>
      giveAppAccessAction({ ...target, who, level: level as AppLevel }),
    );
  return (
    <SharingSheet
      title={`Zugang zu „${app.name}“`}
      path={list?.isPublished ? baseAppPath(workspaceId, app.id) : null}
      sharing={sharing}
      onClose={onClose}
    >
      {list && (
        <>
          {!list.isPublished && (
            <Notice>
              Diese App ist noch nicht veröffentlicht. Der Zugang wirkt erst
              nach dem Veröffentlichen.
            </Notice>
          )}
          {list.isArchived ? (
            <p className={SHARE_DETAIL}>
              Die Base ist archiviert. Zugänge lassen sich nur noch entziehen,
              und niemand ändert etwas über die App.
            </p>
          ) : (
            <HolderForm
              takesGroups={list.takesGroups}
              groups={list.groups}
              label="Zugang"
              choices={LEVELS}
              hint={
                list.canInvite
                  ? "Eine unbekannte E-Mail wird als Gast eingeladen und sieht nur diese App."
                  : "Du kannst allen Zugang geben, die schon im Workspace sind. Neue Personen lädt ein Owner oder Admin des Workspace ein."
              }
              note="„Bearbeiten“ ändert die Felder, die in der App dafür freigegeben sind. Auch wer die Base verwaltet, ändert Werte dort nur mit einem eigenen Zugang. Füge dich dafür selbst hinzu."
              busy={sharing.busy}
              onAdd={give}
            />
          )}
          <SharingNotice sharing={sharing} />
          <ul aria-label="Zugang" className={flatList}>
            <li className={SHARE_ROW}>
              <HolderSign icon="database" />
              <span className="flex min-w-0 flex-1 basis-32 flex-col">
                <span className="font-semibold">Alle, die die Base sehen</span>
                <span className={SHARE_DETAIL}>
                  Ansehen, ohne eigenen Zugang
                </span>
              </span>
            </li>
            {list.grants.map((grant) => {
              const { id, holder, level } = grant;
              const name = holderName(grant);
              return (
                <HolderRow
                  key={id}
                  holder={holder}
                  label="Zugang"
                  choices={LEVELS}
                  value={level}
                  chosen={sharing.pendingOf(id)}
                  isFixed={list.isArchived}
                  ending={
                    holder.kind === "invitation"
                      ? `Die Einladung an ${name} öffnet diese App dann nicht mehr.`
                      : `${name} verliert diesen Zugang sofort, auch wenn die App gerade offen ist. Zugriff über die Base oder einen anderen Zugang bleibt.`
                  }
                  onAsk={sharing.setAsked}
                  onChange={(next) =>
                    sharing.change(id, next as AppLevel, () =>
                      changeAppAccessAction({
                        ...known(grant),
                        level: next as AppLevel,
                      }),
                    )
                  }
                  onEnd={() =>
                    void sharing.end(() => endAppAccessAction(known(grant)))
                  }
                  onInvite={
                    list.canInvite && !list.isArchived
                      ? () => void give(name, level)
                      : undefined
                  }
                />
              );
            })}
          </ul>
          {list.hasMore && (
            <Button
              className="self-start"
              aria-busy={sharing.busy}
              onClick={() => {
                const more = limit + LIMIT;
                void run(() =>
                  loadAppAccessAction({ ...target, limit: more }),
                ).then((isDone) => isDone && setLimit(more));
              }}
            >
              Weitere anzeigen
            </Button>
          )}
        </>
      )}
    </SharingSheet>
  );
}
