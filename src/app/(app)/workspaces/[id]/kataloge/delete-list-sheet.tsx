"use client";

import { useState, type ReactNode } from "react";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { FormSheet } from "@/app/_ui/form-sheet";
import type { ListedCatalog } from "@/lib/catalogs/rules";
import { deleteListAction } from "./list-actions";

/** Says first what follows; `children` is that. */
export function DeleteListSheet({
  workspaceId,
  catalog,
  list,
  onClose,
  children,
}: {
  workspaceId: string;
  catalog: ListedCatalog;
  list: { id: string; name: string; version: number };
  onClose: () => void;
  children: ReactNode;
}) {
  const [error, setError] = useState<string>();
  async function send() {
    setError(undefined);
    const message = await deleteListAction(
      workspaceId,
      catalog,
      list.id,
      list.version,
    ).catch(() => NO_ANSWER);
    if (message) setError(message);
    else onClose();
  }
  return (
    <FormSheet
      title={`Liste „${list.name}“ löschen`}
      submit="Löschen"
      look="danger"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <div className="flex flex-col gap-3 wrap-anywhere">{children}</div>
    </FormSheet>
  );
}
