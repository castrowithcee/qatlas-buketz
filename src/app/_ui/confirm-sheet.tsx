"use client";

import type { ReactNode } from "react";
import { Button } from "./button";
import { Sheet } from "./sheet";

/** Asks before something that takes access away or has no way back. `children` say what follows. */
export function ConfirmSheet({
  title,
  confirm,
  onClose,
  onConfirm,
  children,
}: {
  title: string;
  confirm: string;
  onClose: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button look="danger" onClick={onConfirm}>
            {confirm}
          </Button>
        </>
      }
    >
      <div className="text-sm wrap-anywhere">{children}</div>
    </Sheet>
  );
}
