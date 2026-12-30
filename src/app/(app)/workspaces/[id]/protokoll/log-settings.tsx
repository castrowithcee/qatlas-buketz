"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Sheet } from "@/app/_ui/sheet";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import type { AuditMute } from "@/lib/audit/alerts";
import { changeThresholdAction } from "./alert-actions";
import { MutedTokens } from "./muted-tokens";
import { thresholdLabel } from "./alert-text";
import { changeRetentionAction } from "./retention-actions";
import { monthsLabel } from "./retention-text";

const PRESETS = [12, 24, 36, 60];
const UNIT = { label: monthsLabel, own: "Eigene Anzahl Monate" };
const THRESHOLDS = [20, 50, 100];
const CONTENTS = { label: thresholdLabel, own: "Eigene Anzahl Inhalte" };

/** The settings of the audit log, only for owners. */
export function LogSettings({
  workspaceId,
  months,
  version,
  max,
  threshold,
  mutes,
}: {
  workspaceId: string;
  months: number;
  version: number;
  max: number;
  /** Null when it cannot be read. */
  threshold: {
    contents: number | null;
    version: number;
    max: number;
  } | null;
  mutes: AuditMute[];
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button
        icon="settings"
        label="Protokoll einstellen"
        onClick={() => setOpen(true)}
      />
      {isOpen && (
        <Sheet
          title="Protokoll einstellen"
          footer={null}
          onClose={() => setOpen(false)}
        >
          <TrashDaysForm
            action={changeRetentionAction.bind(null, workspaceId)}
            label="Aufbewahren"
            unit={UNIT}
            presets={PRESETS}
            days={months}
            // With the value it was read with: the other setting shares the version.
            version={`${version}:${months}`}
            max={max}
            unlimited={false}
          />
          {threshold && (
            <div className="border-rule mt-4 flex flex-col gap-2 border-t pt-4">
              <TrashDaysForm
                action={changeThresholdAction.bind(null, workspaceId)}
                label="Auffälliges melden"
                unit={CONTENTS}
                presets={THRESHOLDS}
                days={threshold.contents ?? "unlimited"}
                version={`${threshold.version}:${threshold.contents ?? "unlimited"}`}
                max={threshold.max}
                unlimited="Nicht melden"
              />
              <p className="text-muted text-[0.8125rem]">
                Owner bekommen einen Hinweis, wenn jemand so viel löscht,
                verschiebt oder exportiert.
              </p>
              <MutedTokens workspaceId={workspaceId} mutes={mutes} />
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}
