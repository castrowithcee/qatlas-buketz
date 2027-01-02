"use client";

import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import type { Outcome } from "@/app/_ui/entry-table";
import { Sheet } from "@/app/_ui/sheet";
import type { CatalogEntry } from "@/lib/catalogs";
import type { ListedCatalog } from "@/lib/catalogs/rules";
import {
  changeCatalogEntryAction,
  createCatalogEntryAction,
  deleteCatalogEntryAction,
  editForProjectAction,
} from "./actions";
import { CatalogTable, type CatalogActions } from "./catalog-table";

/** One list of statuses or types that the actor may change, see also the operations, which judge it again. */
export type ManagedList = {
  catalog: ListedCatalog;
  id: string;
  /** Of `project` alone. Otherwise several projects can use it. */
  isOwn: boolean;
  /** Whether the actor may change a list of the workspace for all that use it. */
  all: boolean;
  /** A project that uses the list and that the actor manages. */
  project: { id: string; name: string } | null;
  /** All of the list, inactive ones too. */
  entries: CatalogEntry[];
};

const WORDS: Record<
  ListedCatalog,
  { title: string; one: string; edit: string; kept: string }
> = {
  statuses: {
    title: "Status",
    one: "Status",
    edit: "Status bearbeiten",
    kept: "Löschen nimmt einen Status ganz weg. Aufgaben, die ihn noch haben, bekommen einen Ersatz derselben Kategorie oder behalten ihn, ohne dass er weiter zur Auswahl steht.",
  },
  "task-types": {
    title: "Aufgabentypen",
    one: "Aufgabentyp",
    edit: "Typen bearbeiten",
    kept: "Löschen nimmt einen Typ ganz weg. Aufgaben, die ihn noch haben, bekommen einen Ersatz oder behalten ihn, ohne dass er weiter zur Auswahl steht.",
  },
};
export const editLabel = (catalog: ListedCatalog) => WORDS[catalog].edit;

type Scope = "all" | "project";

/**
 * Sends changes of a list to where they belong. For a list of several projects the first one asks whom it is for, and
 * the answer holds as long as the component is there. Render `question` beside the table.
 */
export function useListActions(
  list: ManagedList,
  /** The task that it is done at. */
  taskId?: string,
): { actions: CatalogActions; question: ReactNode; isForAll: boolean } {
  const [allOf, setAllOf] = useState<string>();
  const [answer, setAnswer] = useState<(scope: Scope | null) => void>();
  const { project } = list;
  const isForAll = !list.isOwn && (!project || allOf === list.id);

  const ask = () =>
    new Promise<Scope | null>((resolve) => setAnswer(() => resolve)).finally(
      () => setAnswer(undefined),
    );
  /** Says in the form whom the change is for. Null: there was no answer. */
  async function address(form: FormData): Promise<Scope | null> {
    form.set("listId", list.id);
    if (list.isOwn || !project || isForAll) return "all";
    const scope = list.all ? await ask() : "project";
    if (scope === "all") setAllOf(list.id);
    if (scope === "project") {
      form.set("projectId", project.id);
      if (taskId) form.set("taskId", taskId);
    }
    return scope;
  }
  async function send(
    form: FormData,
    direct: (form: FormData) => Outcome,
  ): Outcome {
    const scope = await address(form);
    if (scope === null) {
      return form.has("entryId")
        ? undefined
        : { message: "Nichts hinzugefügt." };
    }
    return scope === "all" ? direct(form) : editForProjectAction(form);
  }

  return {
    actions: {
      create: (form) => send(form, createCatalogEntryAction),
      change: (form) => send(form, changeCatalogEntryAction),
      remove: async (form) =>
        (await address(form)) ? deleteCatalogEntryAction(form) : undefined,
    },
    question: answer && project && (
      <ScopeSheet project={project.name} onAnswer={answer} />
    ),
    isForAll,
  };
}

function ScopeSheet({
  project,
  onAnswer,
}: {
  project: string;
  onAnswer: (scope: Scope | null) => void;
}) {
  return (
    <Sheet
      title="Für wen gilt die Änderung?"
      onClose={() => onAnswer(null)}
      footer={
        <>
          <Button onClick={() => onAnswer(null)}>Abbrechen</Button>
          <Button onClick={() => onAnswer("all")}>Für alle Projekte</Button>
          <Button look="primary" onClick={() => onAnswer("project")}>
            Nur für dieses Projekt
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm wrap-anywhere">
        <p>
          <strong>Für alle Projekte:</strong> Die Änderung wirkt in jedem
          Projekt mit dieser Liste, auch in Projekten, die du nicht siehst.
        </p>
        <p>
          <strong>Nur für dieses Projekt:</strong> „{project}“ bekommt eine
          eigene Liste mit denselben Einträgen und dieser Änderung. Die Aufgaben
          behalten ihre Werte, und die anderen Projekte bleiben, wie sie sind.
        </p>
      </div>
    </Sheet>
  );
}

/** Whom the changes are for, said before the first one. */
function reachOf({ isOwn, all, project }: ManagedList, isForAll: boolean) {
  if (isOwn) return `Eigene Liste von „${project?.name}“.`;
  if (isForAll) return "Änderungen wirken in allen Projekten mit dieser Liste.";
  return all
    ? "Mehrere Projekte können diese Liste nutzen. Bei der ersten Änderung wählst du, für wen sie gilt."
    : `Mehrere Projekte können diese Liste nutzen. Deine erste Änderung gibt „${project?.name}“ eine eigene Liste mit denselben Einträgen, die anderen Projekte bleiben, wie sie sind.`;
}

/** The entries of one list with everything that can be done with them. */
export function ListEntries({
  workspaceId,
  list,
  taskId,
  startAdding = false,
}: {
  workspaceId: string;
  list: ManagedList;
  taskId?: string;
  /** Begins with the row of a new entry. */
  startAdding?: boolean;
}) {
  const { catalog } = list;
  const words = WORDS[catalog];
  const { actions, question, isForAll } = useListActions(list, taskId);
  const [adding, setAdding] = useState(startAdding);
  const add = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-sm wrap-anywhere">
        {reachOf(list, isForAll)}
      </p>
      <CatalogTable
        workspaceId={workspaceId}
        catalog={catalog}
        title={words.title}
        nameTitle={words.one}
        entries={list.entries}
        canManage
        adding={adding}
        onCloseAdding={() => {
          flushSync(() => setAdding(false));
          add.current?.focus();
        }}
        actions={actions}
      />
      {!adding && (
        <Button
          ref={add}
          look="quiet"
          icon="plus"
          className="self-start text-sm"
          onClick={() => setAdding(true)}
        >
          Hinzufügen
        </Button>
      )}
      {catalog === "statuses" && (
        <p className="text-muted text-sm">
          Die Kategorie sagt, ob eine Aufgabe mit diesem Status offen, erledigt
          oder verworfen ist, und steht nach dem Anlegen fest.
        </p>
      )}
      <p className="text-muted text-sm">{words.kept}</p>
      {question}
    </div>
  );
}

export function ListSheet({
  onClose,
  ...list
}: Parameters<typeof ListEntries>[0] & { onClose: () => void }) {
  return (
    <Sheet wide title={editLabel(list.list.catalog)} onClose={onClose}>
      <ListEntries {...list} />
    </Sheet>
  );
}
