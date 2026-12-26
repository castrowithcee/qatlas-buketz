"use client";

import { buttonClass } from "@/app/_ui/button";
import {
  allowPublicSharesAction,
  endPublicShareAction,
} from "@/app/_ui/public-share-actions";
import type { ListedPublicShare } from "@/lib/shares";
import { LinksOverview } from "./links-overview";

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** Everything public in the workspace and the switch that lets all of it rest. */
export function PublicShares({
  workspaceId,
  allowed,
  version,
  shares,
}: {
  workspaceId: string;
  allowed: boolean;
  version: number;
  shares: ListedPublicShare[];
}) {
  return (
    <LinksOverview
      title="Seiten und Teamspaces"
      allowed={allowed}
      links={shares}
      texts={{
        switch: "Öffentliche Freigaben erlauben",
        on: "Seiten und Teamspaces lassen sich über einen Link ohne Konto lesbar machen.",
        off: "Abgeschaltet. Kein Link öffnet etwas, die Freigaben ruhen.",
        empty: "Nichts ist öffentlich.",
        list: "Öffentliche Inhalte",
        isOn: "Öffentliche Freigaben sind wieder erlaubt.",
        isOff: "Öffentliche Freigaben sind abgeschaltet.",
        askOff: "Öffentliche Freigaben abschalten?",
        offFollows:
          "Alle öffentlichen Links dieses Workspace sind sofort nicht mehr erreichbar.",
        askOn: "Öffentliche Freigaben wieder erlauben?",
        onFollows: (count) =>
          count === 0
            ? "Seiten und Teamspaces lassen sich dann wieder veröffentlichen."
            : count === 1
              ? "1 öffentlicher Link ist dann sofort wieder erreichbar."
              : `${count} öffentliche Links sind dann sofort wieder erreichbar.`,
        askEnd: "Freigabe beenden?",
        end: "Freigabe beenden",
        endFollows: ({ target, domain }) =>
          `Der Link zu „${target.title}“ ist sofort ungültig.${domain ? ` Auch unter ${domain} ist dann nichts mehr zu lesen, und die Domain wird entfernt.` : ""}`,
        nameOf: ({ target }) => target.title,
      }}
      onAllow={async (next, confirmed) => {
        const result = await allowPublicSharesAction({
          workspaceId,
          allowed: next,
          version,
          confirmed,
        });
        return result.status === "confirmation_required"
          ? { status: result.status, count: result.shares }
          : result;
      }}
      onEnd={(share) =>
        endPublicShareAction({
          target: { kind: share.target.kind, id: share.target.id },
          shareId: share.id,
          version: share.version,
        })
      }
    >
      {(share) => ({
        lines: (
          <>
            <span className="font-semibold wrap-anywhere">
              {share.target.title}
            </span>
            <span className="text-muted wrap-anywhere">
              {share.target.kind === "teamspace"
                ? "Ganzer Teamspace"
                : `Seite in ${share.place.name}`}
              , seit {day.format(new Date(share.createdOn))}
            </span>
            <span className="text-muted">
              Suchmaschinen: {share.searchable ? "ja" : "nein"}
            </span>
            {share.domain && (
              <span className="text-muted wrap-anywhere">
                Eigene Domain: {share.domain}
              </span>
            )}
            {share.bases > 0 && (
              <span className="text-muted">
                {share.bases === 1
                  ? "Zeigt Einträge aus 1 Base"
                  : `Zeigt Einträge aus ${share.bases} Bases`}
              </span>
            )}
          </>
        ),
        action: allowed && (
          <a
            href={share.path}
            target="_blank"
            rel="noreferrer"
            className={buttonClass()}
          >
            Link öffnen
            <span className="sr-only">: {share.target.title}</span>
          </a>
        ),
      })}
    </LinksOverview>
  );
}
