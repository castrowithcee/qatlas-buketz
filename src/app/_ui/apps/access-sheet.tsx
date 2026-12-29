"use client";

import { useId, useState, type FormEvent } from "react";
import type { AppGrant, AppLevel } from "@/lib/apps";
import { APP_LEVELS } from "@/lib/apps/levels";
import { appAddressPath, APPS_PATH } from "@/lib/auth/routes";
import { Button } from "../button";
import { Check, controlClass } from "../choice";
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
  changeAppAddressAction,
  changeAppBotsAction,
  changePublicEditLinksAction,
  changePublicLimitsAction,
  endAppAccessAction,
  giveAppAccessAction,
  loadAppAccessAction,
  type AppAccessList,
} from "./access-actions";
import { LEVEL_NAMES } from "./level-names";
import { AppBots } from "./bot-protection";
import { PublicAccess } from "./public-access";
import { PublicEditLinks } from "./public-edit-links";
import { PublicLimits } from "./public-limits";

const LEVELS = APP_LEVELS.map((id) => ({ id, name: LEVEL_NAMES[id] }));
const LIMIT = 100;

/** Under which address the app is reached, and what somebody without a session finds there. */
function AddressForm({
  list,
  busy,
  onChange,
}: {
  list: AppAccessList;
  busy: boolean;
  onChange: (change: { address?: string; showsAtSignIn?: boolean }) => void;
}) {
  const id = useId();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entered = new FormData(event.currentTarget).get("address");
    onChange({ address: String(entered) });
  }
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 text-sm"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        Adresse
      </h3>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 basis-48 items-center gap-1.5">
          <span className="sr-only">Kurzname</span>
          <span aria-hidden="true" className="text-muted">
            {APPS_PATH}/
          </span>
          <input
            // What is stored now, also after somebody else changed it.
            key={list.address}
            name="address"
            defaultValue={list.address ?? ""}
            placeholder="Kurzname"
            aria-describedby={`${id}-hint`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={controlClass}
          />
        </label>
        <Button type="submit" aria-busy={busy}>
          Speichern
        </Button>
      </form>
      <p id={`${id}-hint`} className={SHARE_DETAIL}>
        Hier öffnen und melden sich alle in der App an. Der Kurzname gilt für
        die ganze Instanz. Ohne ihn steht dort die ID der App. Frühere Kurznamen
        leiten weiter.
      </p>
      {/* The sign-in tells nobody of an app in a personal area. */}
      {list.takesGroups && (
        <>
          <Check
            checked={list.showsAtSignIn}
            aria-describedby={`${id}-look`}
            onChange={({ target }) =>
              onChange({ showsAtSignIn: target.checked })
            }
          >
            Anmeldeseite zeigt Name, Symbol und Gestaltung
          </Check>
          <p id={`${id}-look`} className={SHARE_DETAIL}>
            {list.opening.isPublic
              ? "Solange die App öffentlich ist, sehen das ohnehin alle, die die Adresse kennen."
              : "Das sehen dann alle, die die Adresse kennen. Ausgeschaltet verrät sie Fremden nicht, dass es die App gibt."}
          </p>
        </>
      )}
    </section>
  );
}

/** Who uses an app without a right in its base, and giving that to more people and groups. */
export function AppAccessSheet({
  baseId,
  app,
  onClose,
}: {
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
      path={list?.isPublished ? appAddressPath(list.address ?? app.id) : null}
      sharing={sharing}
      onClose={onClose}
    >
      {list && (
        <>
          <SharingNotice sharing={sharing} />
          <PublicAccess {...{ target, list, sharing }} />
          {list.opening.editLinks && !list.isArchived && (
            <PublicEditLinks
              editLinks={list.opening.editLinks}
              busy={sharing.busy}
              onChange={(editLinks) =>
                void run(() =>
                  changePublicEditLinksAction({ ...target, ...editLinks }),
                )
              }
            />
          )}
          {list.opening.limits && !list.isArchived && (
            <PublicLimits
              limits={list.opening.limits}
              busy={sharing.busy}
              onChange={(limits) =>
                void run(() =>
                  changePublicLimitsAction({ ...target, ...limits }),
                )
              }
            />
          )}
          {!list.isArchived && (
            <AppBots
              list={list}
              busy={sharing.busy}
              onChange={(chosen) =>
                void run(() => changeAppBotsAction({ ...target, ...chosen }))
              }
            />
          )}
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
              scope={{ kind: "app_access", baseId, appId: app.id }}
              canInvite={list.canInvite}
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
          {!list.isArchived && (
            <AddressForm
              list={list}
              busy={sharing.busy}
              onChange={(change) =>
                void run(() =>
                  changeAppAddressAction({
                    ...target,
                    version: list.version,
                    ...change,
                  }),
                )
              }
            />
          )}
        </>
      )}
    </SharingSheet>
  );
}
