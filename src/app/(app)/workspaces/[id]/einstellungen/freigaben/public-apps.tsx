"use client";

import { endPublicAppAction } from "@/app/_ui/apps/access-actions";
import { buttonClass } from "@/app/_ui/button";
import { allowPublicAppsAction } from "@/app/_ui/public-share-actions";
import { appAddressPath } from "@/lib/auth/routes";
import type { ListedPublicApp } from "@/lib/shares";
import { LinksOverview } from "./links-overview";

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** Every public app in the workspace and the switch that lets all of them rest. */
export function PublicApps({
  workspaceId,
  allowed,
  version,
  apps,
}: {
  workspaceId: string;
  allowed: boolean;
  version: number;
  apps: ListedPublicApp[];
}) {
  return (
    <LinksOverview
      title="Apps"
      allowed={allowed}
      links={apps}
      texts={{
        switch: "Öffentliche Apps erlauben",
        on: "Wer eine Base verwaltet, kann ihre Apps ohne Konto öffnen lassen.",
        off: "Abgeschaltet. Apps öffnen sich nur mit Zugang, öffentliche ruhen.",
        empty: "Keine App ist öffentlich.",
        list: "Öffentliche Apps",
        isOn: "Öffentliche Apps sind wieder erlaubt.",
        isOff: "Öffentliche Apps sind abgeschaltet.",
        askOff: "Öffentliche Apps abschalten?",
        offFollows:
          "Alle öffentlichen Apps dieses Workspace öffnen sich sofort nur noch mit Zugang.",
        askOn: "Öffentliche Apps wieder erlauben?",
        onFollows: (count) =>
          count === 0
            ? "Apps lassen sich dann wieder öffentlich machen."
            : count === 1
              ? "1 App ist dann sofort wieder ohne Konto im Internet sichtbar."
              : `${count} Apps sind dann sofort wieder ohne Konto im Internet sichtbar.`,
        askEnd: "App nicht mehr öffentlich?",
        end: "Zurückstellen",
        endFollows: ({ name }) =>
          `„${name}“ öffnen dann sofort nur noch Eingeladene. Bestehende Zugänge bleiben.`,
        nameOf: ({ name }) => name,
      }}
      onAllow={async (next, confirmed) => {
        const result = await allowPublicAppsAction({
          workspaceId,
          allowed: next,
          version,
          confirmed,
        });
        return result.status === "confirmation_required"
          ? { status: result.status, count: result.apps }
          : result;
      }}
      onEnd={({ id, base }) =>
        endPublicAppAction({ baseId: base.id, appId: id, limit: 1 })
      }
    >
      {({ name, base, address, createdOn }) => ({
        lines: (
          <>
            <span className="font-semibold wrap-anywhere">{name}</span>
            <span className="text-muted wrap-anywhere">
              App in {base.name}, seit {day.format(new Date(createdOn))}
            </span>
          </>
        ),
        action: allowed && (
          <a
            href={appAddressPath(address)}
            target="_blank"
            rel="noreferrer"
            className={buttonClass()}
          >
            Öffnen
            <span className="sr-only">: {name}</span>
          </a>
        ),
      })}
    </LinksOverview>
  );
}
