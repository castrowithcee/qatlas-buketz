"use client";

import { useEffect, useRef, useState } from "react";
import {
  createPageViewAction,
  loadBaseChoicesAction,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/actions";
import type { BaseChoices } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/load";
import { Button } from "../button";
import { Select } from "../choice";
import { Notice } from "../form";
import { Icon, type IconName } from "../icons";
import { PRESENTATION } from "../presentations";

const NO_ANSWER = "Keine Antwort. Prüfe die Verbindung und versuche es erneut.";

/** What a view of its own for the place begins with. */
const OWN = {
  base: {
    query: "",
    name: "Eigene Ansicht nur für diese Stelle",
    note: "Filter, Sortierung und Darstellung gelten nur hier.",
  },
  chart: {
    query: "?darstellung=diagramm",
    name: "Neues Diagramm nur für diese Stelle",
    note: "Art, Wert und Gruppe wählst du danach am Diagramm.",
  },
  figure: {
    query: "?darstellung=diagramm&diagramm=kennzahl",
    name: "Neue Kennzahl nur für diese Stelle",
    note: "Zeigt zuerst die Anzahl der Einträge. Den Wert wählst du danach.",
  },
};
export type ShownAs = keyof typeof OWN;

/**
 * What of a base stands in a block: a view of its own for this place, or one that is shared in the base. A
 * personal one, which others would not see, is copied into a view for this place.
 */
export function ViewChoice({
  pageId,
  baseId,
  as = "base",
  onChoose,
}: {
  pageId: string;
  baseId: string;
  /** Anything but "base" offers only charts. */
  as?: ShownAs;
  /** Without a view for a base that has no table yet. */
  onChoose: (viewId?: string) => void;
}) {
  const [tableId, setTableId] = useState<string>();
  const [choices, setChoices] = useState<BaseChoices | null>();
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const [isLoading, setLoading] = useState(true);
  useEffect(() => {
    let isStale = false;
    const answer = (found: BaseChoices | null) => {
      if (isStale) return;
      setChoices(found);
      setLoading(false);
    };
    loadBaseChoicesAction(baseId, tableId).then(answer, () => answer(null));
    return () => void (isStale = true);
  }, [baseId, tableId]);
  const list = useRef<HTMLDivElement>(null);
  const isLoaded = choices !== undefined;
  // The search that led here took the focus with it.
  useEffect(() => {
    if (isLoaded) {
      list.current!.querySelector<HTMLElement>("select, button")?.focus();
    }
  }, [isLoaded]);

  async function make(query: string) {
    if (isBusy) return;
    setBusy(true);
    setError(undefined);
    const answer = await createPageViewAction({
      pageId,
      baseId,
      tableId: choices!.tableId!,
      query,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    setBusy(false);
    if (answer.status === "refused") setError(answer.message);
    else onChoose(answer.view.id);
  }

  const choice = (
    key: string,
    icon: IconName,
    name: string,
    note: string,
    choose: () => void,
  ) => (
    <li key={key}>
      <Button
        look="quiet"
        className="text-fg w-full !justify-start text-start wrap-anywhere"
        disabled={isBusy || isLoading}
        onClick={choose}
      >
        <Icon name={icon} />
        <span className="min-w-0">
          {name}
          <span className="text-muted block text-[0.8125rem] font-normal">
            {note}
          </span>
        </span>
      </Button>
    </li>
  );
  const own = OWN[as];
  const views = (choices?.views ?? []).filter(
    ({ presentation }) => as === "base" || presentation === "chart",
  );
  return (
    <div ref={list} className="flex flex-col gap-3" aria-busy={isLoading}>
      {!isLoaded && (
        <p role="status" className="text-muted text-sm">
          Ansichten werden geladen.
        </p>
      )}
      {choices === null && (
        <Notice tone="error">
          Die Ansichten konnten nicht geladen werden, oder du siehst diese Base
          nicht mehr.
        </Notice>
      )}
      {choices && choices.tables.length > 1 && (
        <Select
          label="Tabelle"
          options={choices.tables}
          value={tableId ?? choices.tableId!}
          onChange={({ target }) => {
            setLoading(true);
            setTableId(target.value);
          }}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {choices && (
        <ul aria-label="Ansichten" className="flex flex-col">
          {choices.tableId === null
            ? choice(
                "none",
                "database",
                "Base einbetten",
                as === "base"
                  ? "Sie hat noch keine Tabelle. Die erste erscheint hier von selbst."
                  : "Sie hat noch keine Tabelle. Die erste erscheint hier, als Diagramm zeigst du sie dann unter „Anzeige“.",
                () => onChoose(),
              )
            : choice(
                "own",
                "plus",
                own.name,
                own.note,
                () => void make(own.query),
              )}
          {views
            .filter(({ shared }) => shared)
            .map(({ id, name, presentation }) =>
              choice(
                id,
                PRESENTATION[presentation].icon,
                name,
                `${PRESENTATION[presentation].name}, geteilt in der Base`,
                () => onChoose(id),
              ),
            )}
          {views
            .filter(({ shared }) => !shared)
            .map(({ id, name, presentation, query }) =>
              choice(
                id,
                PRESENTATION[presentation].icon,
                name,
                "Nur für dich. Wird als eigene Ansicht dieser Stelle übernommen.",
                () => void make(query),
              ),
            )}
        </ul>
      )}
    </div>
  );
}
