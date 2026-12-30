"use client";

import type { Color } from "@/lib/catalogs/rules";
import Link from "next/link";
import { ShortId } from "@/app/_ui/short-id";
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
import { sectionClass, sectionHeading } from "@/app/_ui/section";
import type { DependentTask } from "@/lib/tasks";
import type { CommentTarget } from "../comment-actions";
import { searchTasksAction, type SearchAnswer } from "../dependency-actions";
import { StatusChangeProvider } from "../status-change";
import {
  addSubtaskAction,
  changeParentAction,
  type AddSubtaskAnswer,
  type ParentAnswer,
} from "../subtask-actions";
import {
  hiddenSubtasksText,
  openPartsNote,
  subtaskProgress,
  type SubtaskCounts,
} from "../subtask-info";
import { TaskCheck } from "../task-check";
import { Hidden, NO_ANSWER, useSend } from "./use-send";

export type SubtaskEntry = DependentTask & {
  href: string | null;
  /** Present while the account may tick it off. */
  check: {
    projectId: string;
    version: number;
    nextStatus: string;
    /** Of its current status. */
    color?: Color;
  } | null;
};

const lostAdd = (form: FormData): AddSubtaskAnswer => ({
  status: "refused",
  title: String(form.get("title") ?? ""),
  message: NO_ANSWER,
});
const lostParent = (): ParentAnswer => ({
  status: "refused",
  message: NO_ANSWER,
});
const lostSearch = (form: FormData): SearchAnswer => ({
  status: "refused",
  query: String(form.get("query") ?? ""),
  message: NO_ANSWER,
});

export function SubtaskList({
  target,
  version,
  done,
  counts,
  entries,
  parentId,
  hasParent,
  canEdit,
}: {
  target: CommentTarget;
  version: number;
  done: boolean;
  counts: SubtaskCounts;
  entries: SubtaskEntry[];
  parentId: string | null;
  hasParent: boolean;
  canEdit: boolean;
}) {
  const add = useSend<AddSubtaskAnswer>(addSubtaskAction, lostAdd);
  const move = useSend<ParentAnswer>(changeParentAction, lostParent);
  const search = useSend<SearchAnswer>(searchTasksAction, lostSearch);
  const titleField = useFieldError();
  const wantedField = useFieldError();
  const [typed, setTyped] = useState<string | null>(null);
  const [seen, setSeen] = useState(add.answer);
  if (add.answer !== seen) {
    setSeen(add.answer);
    if (add.answer?.status === "added") setTyped("");
  }
  // Without JavaScript the page is new after each form, so the text comes back with the answer.
  const title =
    typed ?? (add.answer?.status === "refused" ? add.answer.title : "");
  const [wanted, setWanted] = useState<string | null>(null);
  const query = wanted ?? search.answer?.query ?? "";
  const found = search.answer?.status === "found" ? search.answer : null;
  const hits =
    found?.hits.filter(({ id, editable }) => editable && id !== parentId) ?? [];
  const progress = subtaskProgress(counts);
  const hidden = counts.hiddenSubtasks;
  const {
    isOpen: isAddingOpen,
    open: openAdding,
    close: closeAdding,
    panelRef: addingRef,
    onKeyDown: onAddingKeyDown,
  } = useAddPanel("subtask", canEdit);
  const {
    isOpen: isMovingOpen,
    close: closeMoving,
    panelRef: movingRef,
    onKeyDown: onMovingKeyDown,
  } = useAddPanel("parent", canEdit);
  // What an answer says is seen, also in a page that is new without JavaScript.
  const isAdding = isAddingOpen || add.answer?.status === "refused";
  const isMoving =
    isMovingOpen || search.answer !== null || move.answer !== null;
  const layout = sectionClass.replace("flex ", "");

  const parentForm = (
    intent: "set" | "remove",
    fields: Record<string, string>,
    control: string,
    label: string,
    name?: string,
  ) => (
    <form {...move.form} data-control={control}>
      <Hidden
        fields={{ ...target, ...fields, intent, version: String(version) }}
      />
      <Button type="submit" look="quiet" disabled={move.busy} aria-label={name}>
        {label}
      </Button>
    </form>
  );

  return (
    <>
      <section
        className={`group/part ${layout} ${shownClass(progress !== null || isAdding)}`}
      >
        <PartHeading
          title="Unteraufgaben"
          onAdd={canEdit && progress ? openAdding : undefined}
        />
        {progress && <p className="text-muted">{progress} abgeschlossen</p>}
        {done && counts.openSubtasks > 0 && (
          <Notice>{openPartsNote(counts.openSubtasks)}</Notice>
        )}
        {progress && (
          <ul aria-label="Unteraufgaben" className="flex flex-col">
            {entries.map((entry) => {
              const closed = entry.statusCategory !== "open";
              const row = (
                <div className="min-h-target flex flex-wrap items-center gap-x-2">
                  {entry.check && (
                    <TaskCheck
                      taskId={entry.id}
                      version={entry.check.version}
                      title={entry.title}
                      done={entry.statusCategory === "done"}
                      color={entry.check.color}
                      nextStatus={entry.check.nextStatus}
                    />
                  )}
                  <span className="min-w-0 flex-1 basis-40 break-words">
                    <ShortId copy id={entry.shortId} className="me-1.5" />
                    {entry.href ? (
                      <Link
                        href={entry.href}
                        className="min-h-target inline-flex items-center hover:underline"
                      >
                        {entry.title}
                      </Link>
                    ) : (
                      entry.title
                    )}
                    {closed ? " (abgeschlossen)" : ""}
                  </span>
                </div>
              );
              return (
                <li key={entry.id}>
                  {entry.check ? (
                    <StatusChangeProvider projectId={entry.check.projectId}>
                      {row}
                    </StatusChangeProvider>
                  ) : (
                    row
                  )}
                </li>
              );
            })}
            {hidden > 0 && <li>{hiddenSubtasksText(hidden)}</li>}
          </ul>
        )}
        {canEdit && (
          <div
            ref={addingRef}
            onKeyDown={onAddingKeyDown}
            className={`${shownClass(isAdding)} flex-col gap-1.5`}
          >
            <form
              {...add.form}
              data-control="subtask-add"
              className="flex flex-wrap items-end gap-2"
              onBlur={(event) => {
                // Left empty, the field goes again.
                if (
                  !title &&
                  !event.currentTarget.contains(event.relatedTarget)
                ) {
                  closeAdding();
                }
              }}
            >
              <Hidden fields={target} />
              <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
                <label className="flex min-w-0 flex-col">
                  <span className="sr-only">Neue Unteraufgabe</span>
                  <input
                    name="title"
                    placeholder="Unteraufgabe hinzufügen"
                    required
                    autoComplete="off"
                    readOnly={add.busy}
                    className={controlClass}
                    {...titleField.control}
                    value={title}
                    onChange={({ target: { value } }) => setTyped(value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setTyped("");
                    }}
                  />
                </label>
                {titleField.error}
              </div>
              {/* Enter sends; the button joins once there is something to send. */}
              <span className={title ? "" : "hidden noscript:inline"}>
                <Button type="submit" disabled={add.busy}>
                  Anlegen
                </Button>
              </span>
            </form>
            <div aria-live="polite">
              {add.answer?.status === "refused" && (
                <Notice tone="error">{add.answer.message}</Notice>
              )}
              {add.answer?.status === "added" && (
                <Notice>„{add.answer.title}“ angelegt.</Notice>
              )}
            </div>
          </div>
        )}
      </section>
      {canEdit && (
        <section
          ref={movingRef}
          onKeyDown={onMovingKeyDown}
          aria-label="Hauptaufgabe"
          className={`${layout} ${shownClass(isMoving)}`}
        >
          <h3 className={sectionHeading}>Hauptaufgabe</h3>
          {move.answer?.status === "refused" && (
            <Notice tone="error">{move.answer.message}</Notice>
          )}
          {hasParent &&
            parentForm("remove", {}, "parent-remove", "Von Hauptaufgabe lösen")}
          <form
            {...search.form}
            data-control="parent-search"
            className="flex flex-wrap items-end gap-2"
          >
            <Hidden fields={target} />
            <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
              <label className="flex min-w-0 flex-col gap-1">
                <span>Hauptaufgabe über den Titel suchen</span>
                <input
                  type="search"
                  name="query"
                  required
                  className={controlClass}
                  {...wantedField.control}
                  value={query}
                  onChange={({ target: { value } }) => {
                    setWanted(value);
                    move.reset();
                  }}
                />
              </label>
              {wantedField.error}
            </div>
            <Button type="submit" disabled={search.busy}>
              Suchen
            </Button>
          </form>
          {search.answer?.status === "refused" && (
            <Notice tone="error">{search.answer.message}</Notice>
          )}
          {found && hits.length === 0 && (
            <Notice>Keine passende Aufgabe in diesem Projekt.</Notice>
          )}
          {hits.length > 0 && (
            <ul aria-label="Mögliche Hauptaufgaben">
              {hits.map((hit) => (
                <li key={hit.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 basis-40 break-words">
                    <ShortId id={hit.shortId} />
                    {hit.title}
                  </span>
                  {parentForm(
                    "set",
                    { parentId: hit.id },
                    `parent-set-${hit.id}`,
                    "Darunter hängen",
                    `Unter „${hit.title}“ hängen`,
                  )}
                </li>
              ))}
            </ul>
          )}
          {found?.more && (
            <Notice>Es gibt weitere Treffer. Gib mehr vom Titel ein.</Notice>
          )}
          <CloseAdd onClose={closeMoving} />
        </section>
      )}
    </>
  );
}
