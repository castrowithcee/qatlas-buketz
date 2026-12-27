"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Sheet } from "@/app/_ui/sheet";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import { changeRetentionAction } from "./retention-actions";
import { monthsLabel } from "./retention-text";

const PRESETS = [12, 24, 36, 60];
const UNIT = { label: monthsLabel, own: "Eigene Anzahl Monate" };

/** The settings of the audit log, only for owners. */
export function LogSettings({
  workspaceId,
  months,
  version,
  max,
}: {
  workspaceId: string;
  months: number;
  version: number;
  max: number;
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
            version={String(version)}
            max={max}
            unlimited={false}
          />
        </Sheet>
      )}
    </>
  );
}
