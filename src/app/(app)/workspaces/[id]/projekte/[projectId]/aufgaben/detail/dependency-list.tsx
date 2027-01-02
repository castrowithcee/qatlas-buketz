"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CloseAdd,
  PartHeading,
  shownClass,
  useAddPanel,
} from "@/app/_ui/add-part";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { useFieldError } from "@/app/_ui/field-error";
import { Notice } from "@/app/_ui/form";
import { RemoveAction } from "@/app/_ui/row-actions";
import { sectionClass } from "@/app/_ui/section";
import { knownAs } from "@/app/_ui/page-loading/known-task";
import { ShortId } from "@/app/_ui/short-id";
import type { DependentTask, HiddenDependencies } from "@/lib/tasks";
import type { CommentTarget } from "../comment-actions";
import {
  changeDependencyAction,
  searchTasksAction,
  type ChangeAnswer,
  type Direction,
  type SearchAnswer,
  type SearchHit,
} from "../dependency-actions";
import { Hidden, NO_ANSWER, useSend } from "./use-send";

export type Dependency = DependentTask & {
  href: string | null;
  removable: boolean;
};

const TITLE: Record<Direction, string> = {
  blockedBy: "Wartet auf",
  blocks: "Blockiert",
};

const lost = (form: FormData) => ({
  status: "refused" as const,
  query: String(form.get("query") ?? ""),
  message: NO_ANSWER,
});

export function DependencyList({
  target,
  blocked,
  blockedBy,
  blocks,
  hidden,
  canEdit,
}: {
  target: CommentTarget;
  blocked: boolean;
  blockedBy: Dependency[];
  blocks: Dependency[];
  hidden: HiddenDependencies;
  canEdit: boolean;
}) {
  const search = useSend<SearchAnswer>(searchTasksAction, lost);
  const change = useSend<ChangeAnswer>(changeDependencyAction, lost);
  const refusal = change.answer?.status === "refused" ? change.answer : null;
  const needed = useFieldError(undefined, "basis-full");
  const [typed, setTyped] = useState<string | null>(null);
  // Without JavaScript the page is new after each form, so the text comes back with the answer.
  const query = typed ?? search.answer?.query ?? refusal?.query ?? "";
  const found = search.answer?.status === "found" ? search.answer : null;
  const {
    isOpen: isPanelOpen,
    open: openPanel,
    close: closePanel,
    panelRef: panelRef,
    onKeyDown: onPanelKeyDown,
  } = useAddPanel("dependency", canEdit);
  const isAdding = isPanelOpen || search.answer !== null || refusal !== null;
  const isFilled =
    blocked ||
    blockedBy.length + blocks.length + hidden.blockedBy + hidden.blocks > 0;

  const changeForm = (
    intent: "add" | "remove",
    direction: Direction,
    other: DependentTask,
    label: string,
    name: string,
  ) => (
    <form {...change.form} data-control={`${intent}-${direction}-${other.id}`}>
      <Hidden
        fields={{ ...target, otherId: other.id, direction, intent, query }}
      />
      {intent === "remove" ? (
        <Button
          type="submit"
          look="quiet"
          icon="close"
          label={name}
          disabled={change.busy}
        />
      ) : (
        <Button type="submit" disabled={change.busy} aria-label={name}>
          {label}
        </Button>
      )}
    </form>
  );

  const list = (direction: Direction, tasks: Dependency[]) =>
    tasks.length + hidden[direction] > 0 && (
      <section className="flex flex-col gap-1">
        <h4 className="text-muted text-[0.8125rem]">{TITLE[direction]}</h4>
        <ul className="flex flex-col">
          {tasks.map((other) => (
            <li
              key={other.id}
              className="group/row flex flex-wrap items-center gap-2"
            >
              <span className="min-w-0 flex-1 basis-40 break-words">
                <ShortId copy id={other.shortId} className="me-1.5" />
                {other.href ? (
                  <Link
                    prefetch={false}
                    href={other.href}
                    {...knownAs({ title: other.title, shortId: other.shortId })}
                    className="min-h-target inline-flex items-center hover:underline"
                  >
                    {other.title}
                  </Link>
                ) : (
                  other.title
                )}
                {other.statusCategory === "open" ? "" : " (abgeschlossen)"}
              </span>
              {other.removable && (
                <RemoveAction
                  menuLabel={`Aktionen für die Abhängigkeit von „${other.title}“`}
                  itemLabel="Abhängigkeit entfernen"
                >
                  {changeForm(
                    "remove",
                    direction,
                    other,
                    "Entfernen",
                    `${TITLE[direction]} „${other.title}“ entfernen`,
                  )}
                </RemoveAction>
              )}
            </li>
          ))}
          {hidden[direction] > 0 && (
            <li>
              {hidden[direction] === 1
                ? "1 Aufgabe ohne Zugriff"
                : `${hidden[direction]} Aufgaben ohne Zugriff`}
            </li>
          )}
        </ul>
      </section>
    );

  const hit = (other: SearchHit) => (
    <li key={other.id} className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 basis-40 break-words">
        <ShortId id={other.shortId} />
        {other.title}
        {other.statusCategory === "open" ? "" : " (abgeschlossen)"}
      </span>
      <div className="flex flex-wrap gap-2">
        {!blockedBy.some(({ id }) => id === other.id) &&
          changeForm(
            "add",
            "blockedBy",
            other,
            "Wartet auf",
            `Wartet auf „${other.title}“`,
          )}
        {other.editable &&
          !blocks.some(({ id }) => id === other.id) &&
          changeForm(
            "add",
            "blocks",
            other,
            "Blockiert",
            `Blockiert „${other.title}“`,
          )}
      </div>
    </li>
  );

  return (
    <section
      className={`group/part ${sectionClass.replace("flex", "")} ${shownClass(isFilled || isAdding)}`}
    >
      <PartHeading
        title="Abhängigkeiten"
        onAdd={canEdit && isFilled ? openPanel : undefined}
      />
      {blocked && <p className="font-medium">Blockiert</p>}
      {list("blockedBy", blockedBy)}
      {list("blocks", blocks)}
      {refusal && <Notice tone="error">{refusal.message}</Notice>}
      {canEdit && (
        <div
          ref={panelRef}
          onKeyDown={onPanelKeyDown}
          className={`${shownClass(isAdding)} flex-col gap-1.5`}
        >
          <form
            {...search.form}
            data-control="dependency-search"
            className="flex flex-wrap items-end gap-2"
          >
            <Hidden fields={target} />
            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
              <span>Aufgabe über den Titel suchen</span>
              <input
                type="search"
                name="query"
                required
                className={controlClass}
                {...needed.control}
                value={query}
                onChange={({ target: { value } }) => {
                  setTyped(value);
                  change.reset();
                }}
              />
            </label>
            <Button type="submit" disabled={search.busy}>
              Suchen
            </Button>
            {needed.error}
          </form>
          {search.answer?.status === "refused" && (
            <Notice tone="error">{search.answer.message}</Notice>
          )}
          {found && found.hits.length === 0 && (
            <Notice>Keine passende Aufgabe in diesem Projekt.</Notice>
          )}
          {found && found.hits.length > 0 && (
            <ul aria-label="Treffer" className="flex flex-col gap-1">
              {found.hits.map(hit)}
            </ul>
          )}
          {found?.more && (
            <Notice>Es gibt weitere Treffer. Gib mehr vom Titel ein.</Notice>
          )}
          <CloseAdd onClose={closePanel} />
        </div>
      )}
    </section>
  );
}
