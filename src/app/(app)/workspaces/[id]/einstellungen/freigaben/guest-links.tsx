"use client";

import {
  allowGuestsAction,
  endGuestLinkAction,
} from "@/app/_ui/guest-link-actions";
import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import type { ListedGuestLink } from "@/lib/shares";
import { LinksOverview } from "./links-overview";

// The same on the server and in the browser.
const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: DEFAULT_TIME_ZONE,
});

/** Every link in the workspace that lets guests to a board, and the switch that lets all of them rest. */
export function GuestLinks({
  workspaceId,
  allowed,
  version,
  links,
}: {
  workspaceId: string;
  allowed: boolean;
  version: number;
  links: ListedGuestLink[];
}) {
  return (
    <LinksOverview
      title="Boards mit Gästen"
      allowed={allowed}
      links={links}
      texts={{
        switch: "Links für Gäste erlauben",
        on: "Wer einen Ort verwaltet, kann ein einzelnes Board per Link teilen, zum Ansehen oder zum Mitzeichnen ohne Konto.",
        off: "Abgeschaltet. Kein Link öffnet ein Board, die Links ruhen.",
        empty: "Kein Board ist für Gäste offen.",
        list: "Boards mit Gästen",
        isOn: "Links für Gäste sind wieder erlaubt.",
        isOff: "Links für Gäste sind abgeschaltet.",
        askOff: "Links für Gäste abschalten?",
        offFollows:
          "Alle Gäste auf Boards dieses Workspace werden sofort getrennt, und kein Link lässt mehr jemanden hinein.",
        askOn: "Links für Gäste wieder erlauben?",
        onFollows: (count) =>
          count === 0
            ? "Boards lassen sich dann wieder mit Gästen teilen."
            : count === 1
              ? "1 Link lässt dann sofort wieder Gäste auf sein Board."
              : `${count} Links lassen dann sofort wieder Gäste auf ihre Boards.`,
        askEnd: "Link beenden?",
        end: "Link beenden",
        endFollows: ({ board }) =>
          `Der Link zu „${board.name}“ ist sofort ungültig, auch für alle, die gerade darüber da sind. Er lässt sich nicht zurückholen.`,
        nameOf: ({ board }) => board.name,
      }}
      onAllow={async (next, confirmed) => {
        const result = await allowGuestsAction({
          workspaceId,
          allowed: next,
          version,
          confirmed,
        });
        return result.status === "confirmation_required"
          ? { status: result.status, count: result.links }
          : result;
      }}
      onEnd={({ id, version }) =>
        endGuestLinkAction({ boardId: null, linkId: id, version })
      }
    >
      {({ board, place, canDraw, isUsedUp, expiresAt }) => ({
        lines: (
          <>
            <span className="font-semibold wrap-anywhere">{board.name}</span>
            <span className="text-muted wrap-anywhere">
              Board in {place.name}
            </span>
            <span className="text-muted">
              {canDraw ? "Mitzeichnen" : "Ansehen"} bis{" "}
              {day.format(new Date(expiresAt))}
            </span>
            {canDraw && isUsedUp && (
              <span>
                Mitzeichnen aufgebraucht, Gäste können nur noch ansehen. Ein
                neuer Link hilft.
              </span>
            )}
          </>
        ),
      })}
    </LinksOverview>
  );
}
