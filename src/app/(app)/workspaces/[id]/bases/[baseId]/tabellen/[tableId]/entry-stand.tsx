"use client";

import { useEffect, useRef, useState } from "react";
import { useOverviewInstead } from "@/app/_ui/area-return";
import { Button } from "@/app/_ui/button";
import { restoreBaseAction } from "@/app/_ui/base-trash-actions";
import { Notice } from "@/app/_ui/form";
import {
  dropPageData,
  OfferedTexts,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "@/app/_ui/own-text";
import { unsentBelow } from "@/app/_ui/use-save";
import { inputsKey, useSource } from "./source";

/** Above the last state of an open entry that somebody has deleted, for who may restore it. */
export function DeletedEntry({ id, version }: { id: string; version: number }) {
  const { place, reload } = useSource();
  const [isBusy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const box = useRef<HTMLElement>(null);
  const isLeaving = useOverviewInstead();
  useEffect(() => {
    // The inputs are gone, and with them the focus.
    if (document.activeElement === document.body) box.current?.focus();
  }, []);

  async function restore() {
    setBusy(true);
    const { baseId, tableId } = place;
    const answer = await restoreBaseAction({
      kind: "entries",
      baseId,
      tableId,
      entries: [{ id, version }],
    }).catch(() => null);
    setBusy(false);
    if (answer?.status === "restored") return reload();
    setMessage(
      answer?.message ??
        "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
    );
  }

  if (isLeaving) return null;
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label="Gelöschter Eintrag"
      className="border-control rounded-box flex flex-col items-start gap-3 border p-3"
    >
      <Notice tone="error">Dieser Eintrag wurde gelöscht.</Notice>
      <Button disabled={isBusy} onClick={() => void restore()}>
        Wiederherstellen
      </Button>
      {message && <Notice tone="error">{message}</Notice>}
    </section>
  );
}

/** In place of an entry that is not available any more: only what the person had entered, once. */
export function LostEntry({ id }: { id: string }) {
  const prefix = `${inputsKey(useSource().place)}${id}:`;
  const [texts, setTexts] = useState<OwnText[]>([]);
  const isLeaving = useOverviewInstead(unsentBelow(prefix).length > 0);
  useEffect(() => {
    const own = takeOwnTexts(prefix);
    // Taking them changes the store, so it cannot happen while rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTexts((all) => [...all, ...own]);
    dropPageData();
  }, [prefix]);
  if (isLeaving) return null;
  return (
    <div className="flex flex-col gap-4">
      <div role="alert">
        <h2 className="text-base font-semibold">{UNAVAILABLE}</h2>
      </div>
      <OfferedTexts texts={texts} />
    </div>
  );
}
