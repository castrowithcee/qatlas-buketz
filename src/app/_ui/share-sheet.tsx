"use client";

import Link from "next/link";
import { pagePath, sharedPagePath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import type { PageShare } from "@/lib/shares";
import { Check } from "./choice";
import { holderName } from "./ending-shares";
import { flatList } from "./property";
import { PublicShareSection } from "./public-share-section";
import {
  changeShareAction,
  endShareAction,
  loadSharesAction,
  sharePageAction,
  type ShareList,
} from "./share-actions";
import {
  Holder,
  HolderForm,
  HolderRow,
  HolderSign,
  SHARE_DETAIL,
  SHARE_ROW,
  SharingNotice,
  SharingSheet,
  useSharing,
} from "./share-parts";

type Change = { roleId?: string; subpages?: boolean };

/** Whom a single page is shared with, and sharing it with more people and groups. */
export function ShareSheet({
  workspaceId,
  place,
  placeName,
  page,
  onClose,
}: {
  workspaceId: string;
  place: PagePlace;
  placeName: string;
  page: { id: string; title: string };
  onClose: () => void;
}) {
  const sharing = useSharing<ShareList, Change>(() =>
    loadSharesAction(page.id),
  );
  const { list, run, setAsked } = sharing;
  const known = ({ id, version }: PageShare) => ({
    pageId: page.id,
    shareId: id,
    version,
  });
  const change = (share: PageShare, change: Change) =>
    sharing.change(share.id, change, () =>
      changeShareAction({ ...known(share), ...change }),
    );

  const isPersonal = place.kind === "personal";
  const rows = (own: boolean): PageShare[] =>
    list?.shares.filter((share) => (share.page.id === page.id) === own) ?? [];
  return (
    <SharingSheet
      title={`„${page.title}“ teilen`}
      path={sharedPagePath(workspaceId, page.id)}
      sharing={sharing}
      onClose={onClose}
    >
      {list && (
        <>
          <HolderForm
            takesGroups={list.takesGroups}
            groups={list.groups}
            scope={{ kind: "page_share", pageId: page.id }}
            canInvite={list.canInvite}
            label="Rolle"
            choices={list.roles}
            hint={
              list.canInvite
                ? "Eine unbekannte E-Mail wird als Gast eingeladen und sieht nur diese Freigabe."
                : "Du kannst mit allen teilen, die schon im Workspace sind. Neue Personen lädt ein Owner oder Admin des Workspace ein."
            }
            note="Bearbeiter ändern Titel und Inhalt, alle anderen lesen. Kommentare gibt es auf Seiten noch nicht."
            busy={sharing.busy}
            onAdd={(who, roleId, entered) =>
              run(() =>
                sharePageAction({
                  pageId: page.id,
                  who,
                  roleId,
                  subpages: entered.has("subpages"),
                }),
              )
            }
          >
            <Check name="subpages">Mit Unterseiten, auch späteren</Check>
          </HolderForm>
          <SharingNotice sharing={sharing} />
          <ul aria-label="Zugriff" className={flatList}>
            <li className={SHARE_ROW}>
              <HolderSign icon={isPersonal ? "lock" : "users"} />
              <span className="flex min-w-0 flex-1 basis-32 flex-col">
                <span className="font-semibold wrap-anywhere">
                  {isPersonal
                    ? "Alle mit Zugriff auf deinen persönlichen Bereich"
                    : `Alle mit Zugriff auf ${placeName}`}
                </span>
                <span className={SHARE_DETAIL}>Übernommen</span>
              </span>
            </li>
            {rows(true).map((share) => {
              const { holder, role, subpages } = share;
              const name = holderName(share);
              const pending = sharing.pendingOf(share.id);
              return (
                <HolderRow
                  key={share.id}
                  holder={holder}
                  label="Rolle"
                  choices={list.roles}
                  value={role.id}
                  chosen={pending?.roleId}
                  ending={
                    holder.kind === "invitation"
                      ? `Die Einladung an ${name} öffnet diese Seite dann nicht mehr.`
                      : `${name} verliert diese Freigabe${subpages ? " mit allen Unterseiten" : ""} sofort, auch wenn die Seite gerade offen ist. Zugriff über den Ort oder eine andere Freigabe bleibt.`
                  }
                  onAsk={setAsked}
                  onChange={(roleId) => change(share, { roleId })}
                  onEnd={() =>
                    void sharing.end(() => endShareAction(known(share)))
                  }
                  onInvite={
                    list.canInvite
                      ? () =>
                          void run(() =>
                            sharePageAction({
                              pageId: page.id,
                              who: name,
                              roleId: role.id,
                              subpages,
                            }),
                          )
                      : undefined
                  }
                >
                  <Check
                    aria-label={`Mit Unterseiten für ${name}`}
                    checked={pending?.subpages ?? subpages}
                    onChange={({ target: { checked } }) => {
                      const run = () => change(share, { subpages: checked });
                      if (checked) return run();
                      setAsked({
                        title: "Ohne Unterseiten teilen",
                        text: `${name} verliert über diese Freigabe sofort den Zugriff auf alle Unterseiten.`,
                        confirm: "Unterseiten entziehen",
                        run,
                      });
                    }}
                  >
                    Mit Unterseiten
                  </Check>
                </HolderRow>
              );
            })}
            {rows(false).map((share) => (
              <li key={share.id} className={SHARE_ROW}>
                <Holder
                  holder={share.holder}
                  detail={`${share.role.name}, übernommen von „${share.page.title}“`}
                />
                <Link
                  prefetch={false}
                  href={pagePath(workspaceId, place, share.page.id)}
                  aria-label={`Dort ändern: „${share.page.title}“`}
                  onClick={onClose}
                  className="min-h-target inline-flex items-center underline"
                >
                  Dort ändern
                </Link>
              </li>
            ))}
          </ul>
          {!isPersonal && (
            <PublicShareSection target={{ kind: "page", id: page.id }} />
          )}
        </>
      )}
    </SharingSheet>
  );
}
