"use client";

import { useState } from "react";
import { auditAction } from "@/app/_ui/audit-labels";
import { Button } from "@/app/_ui/button";
import type { AuditMute } from "@/lib/audit/alerts";
import { unmuteAlertAction } from "./alert-actions";

/** The tokens that nobody is told of any more, each for one kind of action. */
export function MutedTokens({
  workspaceId,
  mutes,
}: {
  workspaceId: string;
  mutes: AuditMute[];
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function unmute({ tokenId, action, name }: AuditMute) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const done = await unmuteAlertAction(workspaceId, tokenId, action).catch(
      () => false,
    );
    setBusy(false);
    setMessage(
      done
        ? `Für „${name}“ wird wieder gemeldet.`
        : "Das hat nicht geklappt. Versuche es noch einmal.",
    );
  }
  return (
    <>
      <p role="status" className={message ? "text-sm break-words" : "sr-only"}>
        {message}
      </p>
      {mutes.length > 0 && (
        <section aria-label="Nicht mehr gemeldet">
          <h3 className="text-sm font-semibold">Nicht mehr gemeldet</h3>
          <ul className="divide-rule divide-y">
            {mutes.map((mute) => {
              const label = `${auditAction(mute.action).name}: Agent „${mute.name}“ ${
                mute.workspaceAgent ? "des Workspace" : `von ${mute.account}`
              }`;
              return (
                <li
                  key={`${mute.tokenId} ${mute.action}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span className="min-w-0 text-sm break-words">{label}</span>
                  <Button
                    aria-label={`Wieder melden: ${label}`}
                    aria-disabled={busy}
                    onClick={() => void unmute(mute)}
                  >
                    Wieder melden
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
