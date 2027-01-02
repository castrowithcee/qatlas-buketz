"use client";

import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { projectPath, projectSettingsPath } from "@/lib/auth/routes";
import type { CatalogEntry } from "@/lib/catalogs";
import type { EntryList } from "@/lib/catalogs/lists";
import {
  ENTRY_NAME_MAX_LENGTH,
  type ListedCatalog,
} from "@/lib/catalogs/rules";
import { Button } from "@/app/_ui/button";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { controlClass, Select } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { findOptions, SEARCH_FROM } from "@/app/_ui/option";
import { Sheet } from "@/app/_ui/sheet";
import { makeDefaultListAction } from "../projekte/[projectId]/einstellungen/list-actions";
import {
  createCatalogEntryAction,
  changeCatalogEntryAction,
  deleteCatalogEntryAction,
} from "./actions";
import { CatalogTable } from "./catalog-table";
import { DeleteListSheet } from "./delete-list-sheet";
import { createListAction, renameListAction } from "./list-actions";

/** A project that the actor sees; `canManage` is about this one. */
export type ListProject = {
  id: string;
  name: string;
  archived: boolean;
  canManage: boolean;
};

const WORDS: Record<ListedCatalog, { list: string; lose: string }> = {
  statuses: {
    list: "Statusliste",
    lose: "keine Aufgabe verliert ihren Status",
  },
  "task-types": {
    list: "Typenliste",
    lose: "keine Aufgabe verliert ihren Typ",
  },
};

const count = (projects: number) =>
  projects === 1 ? "1 Projekt" : `${projects} Projekte`;

type Action = "rename" | "projects" | "default" | "delete";

/**
 * The lists of statuses or types of a workspace with their entries, and below them those that single projects have for
 * themselves. With only one list of the workspace it is the table alone.
 */
export function ListsSection({
  workspaceId,
  catalog,
  title,
  nameTitle,
  lists,
  entries,
  projects,
  canManage,
  adding,
  onAdding,
}: {
  workspaceId: string;
  catalog: ListedCatalog;
  title: string;
  nameTitle: string;
  /** All that the actor sees, the default one of the workspace in front. */
  lists: EntryList[];
  entries: CatalogEntry[];
  projects: ListProject[];
  canManage: boolean;
  /** The list with the row of a new entry. */
  adding: string | undefined;
  onAdding: (listId: string | undefined) => void;
}) {
  const ids = useId();
  const words = WORDS[catalog];
  const shared = lists.filter((list) => list.projectId === null);
  const several = shared.length > 1;
  const [open, setOpen] = useState(
    () => new Set(shared.filter((list) => list.isDefault).map(({ id }) => id)),
  );
  const [dialog, setDialog] = useState<
    { list: EntryList; action: Exclude<Action, "default"> } | "new"
  >();
  const [error, setError] = useState<string>();
  const [, startDefault] = useTransition();
  const close = () => setDialog(undefined);
  const byId = new Map(projects.map((project) => [project.id, project]));
  const own = lists.flatMap((list) => {
    const project = list.projectId ? byId.get(list.projectId) : undefined;
    return project ? [{ list, project }] : [];
  });

  function select(list: EntryList, action: Action) {
    setError(undefined);
    if (action !== "default") return setDialog({ list, action });
    startDefault(async () => {
      const message = await makeDefaultListAction(
        workspaceId,
        catalog,
        list.id,
        list.version,
        list.name,
      ).catch(() => NO_ANSWER);
      startDefault(() => setError(message ?? undefined));
    });
  }

  const table = (list: EntryList) => (
    <CatalogTable
      workspaceId={workspaceId}
      catalog={catalog}
      title={several ? `${title} der Liste ${list.name}` : title}
      nameTitle={nameTitle}
      entries={entries.filter((entry) => entry.listId === list.id)}
      canManage={canManage}
      adding={adding === list.id}
      onCloseAdding={() => onAdding(undefined)}
      actions={{
        create: (form) => {
          form.set("listId", list.id);
          return createCatalogEntryAction(form);
        },
        change: changeCatalogEntryAction,
        remove: deleteCatalogEntryAction,
      }}
    />
  );
  const addEntry = (list: EntryList) =>
    canManage &&
    adding !== list.id && (
      <Button
        look="quiet"
        icon="plus"
        aria-label={
          several
            ? `${title} in ${list.name} hinzufügen`
            : `${title} hinzufügen`
        }
        onClick={() => onAdding(list.id)}
        className="self-start text-sm noscript:hidden"
      >
        Hinzufügen
      </Button>
    );
  const addList = canManage && (
    <Button
      look="quiet"
      icon="plus"
      aria-label={`Neue ${words.list}`}
      onClick={() => setDialog("new")}
      className="text-muted self-start text-sm noscript:hidden"
    >
      Neue Liste
    </Button>
  );

  return (
    <section id={catalog} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {error && <Notice tone="error">{error}</Notice>}
      {several ? (
        <>
          <p className="text-muted text-sm">
            Listen des Workspace. Eine Änderung wirkt in allen Projekten, die
            die Liste nutzen.
          </p>
          {shared.map((list) => {
            const isOpen = open.has(list.id);
            const body = `${ids}-${list.id}`;
            return (
              <div key={list.id} className="border-line rounded-box border">
                <div className="flex items-center gap-1 pr-1">
                  <h3 className="min-w-0 flex-1">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? body : undefined}
                      onClick={() => {
                        const next = new Set(open);
                        if (!next.delete(list.id)) next.add(list.id);
                        setOpen(next);
                      }}
                      className="hover:bg-hover min-h-target rounded-box flex w-full flex-wrap items-center gap-x-3 px-3 py-1 text-left text-sm"
                    >
                      <Icon
                        name="chevron"
                        className={`size-3 ${isOpen ? "" : "-rotate-90"}`}
                      />
                      <span className="min-w-0 font-semibold wrap-anywhere">
                        {list.name}
                      </span>
                      {list.isDefault && (
                        <span className="bg-active rounded-full px-2 text-xs">
                          Standard
                        </span>
                      )}
                      <span className="text-muted text-xs">
                        {count(list.projects.length)}
                      </span>
                    </button>
                  </h3>
                  {canManage && (
                    <span className="noscript:hidden">
                      <Menu
                        label={`Aktionen für ${words.list} ${list.name}`}
                        look="quiet"
                        items={[
                          { id: "rename", label: "Umbenennen", icon: "edit" },
                          {
                            id: "projects",
                            label: "Nutzende Projekte zeigen",
                            icon: "layers",
                          },
                          ...(list.isDefault
                            ? []
                            : [
                                {
                                  id: "default",
                                  label: "Zum Standard machen",
                                  icon: "check" as const,
                                },
                              ]),
                          {
                            id: "delete",
                            label: "Löschen",
                            icon: "trash",
                            danger: true,
                          },
                        ]}
                        onSelect={(id) => select(list, id as Action)}
                      />
                    </span>
                  )}
                </div>
                {isOpen && (
                  <div id={body} className="flex flex-col gap-2 px-3 pb-2">
                    {table(list)}
                    {addEntry(list)}
                  </div>
                )}
              </div>
            );
          })}
          {addList}
        </>
      ) : (
        shared.map((list) => (
          <div key={list.id} className="flex flex-col gap-2">
            {table(list)}
            <div className="flex flex-wrap gap-2">
              {addEntry(list)}
              {addList}
            </div>
          </div>
        ))
      )}
      {own.length > 0 && (
        <>
          <h3 className="mt-2 text-sm font-semibold">
            Eigene Listen von Projekten
          </h3>
          <ul aria-label={`Eigene Listen: ${title}`} className="text-sm">
            {own.map(({ list, project }) => {
              const unused = !list.projects.includes(project.id);
              return (
                <li
                  key={list.id}
                  className="min-h-target flex flex-wrap items-center gap-x-3 wrap-anywhere"
                >
                  <span className="min-w-0">
                    {project.name}: {list.name}
                  </span>
                  {unused && (
                    <span className="text-muted text-xs">Nicht genutzt</span>
                  )}
                  <Link
                    href={projectSettingsPath(workspaceId, project.id)}
                    prefetch={false}
                    aria-label={`Einstellungen von ${project.name}`}
                    className="underline"
                  >
                    Einstellungen
                  </Link>
                  {unused && project.canManage && (
                    <span className="noscript:hidden">
                      <Menu
                        label={`Aktionen für eigene ${words.list} ${list.name} von ${project.name}`}
                        look="quiet"
                        items={[
                          {
                            id: "delete",
                            label: "Löschen",
                            icon: "trash",
                            danger: true,
                          },
                        ]}
                        onSelect={() => select(list, "delete")}
                      />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {dialog === "new" && (
        <NewListSheet
          workspaceId={workspaceId}
          catalog={catalog}
          lists={shared}
          onCreated={(id) => setOpen((now) => new Set(now).add(id))}
          onClose={close}
        />
      )}
      {dialog && dialog !== "new" && dialog.action === "rename" && (
        <RenameListSheet
          workspaceId={workspaceId}
          catalog={catalog}
          list={dialog.list}
          onClose={close}
        />
      )}
      {dialog && dialog !== "new" && dialog.action === "projects" && (
        <UsingProjectsSheet
          workspaceId={workspaceId}
          list={dialog.list}
          projects={dialog.list.projects.flatMap((id) => byId.get(id) ?? [])}
          onClose={close}
        />
      )}
      {dialog && dialog !== "new" && dialog.action === "delete" && (
        <DeleteListSheet
          workspaceId={workspaceId}
          catalog={catalog}
          list={dialog.list}
          onClose={close}
        >
          {dialog.list.projectId === null ? (
            <p>
              Projekte, die die Liste nutzen, behalten sie als eigene, und{" "}
              {words.lose}.
            </p>
          ) : (
            <p>
              Kein Projekt nutzt diese Liste. Sie wird mit ihren Einträgen
              gelöscht.
            </p>
          )}
          {dialog.list.isDefault && (
            <p>
              Danach ist „{shared.find((list) => !list.isDefault)?.name}“ der
              Standard für neue Projekte.
            </p>
          )}
        </DeleteListSheet>
      )}
    </section>
  );
}

function NewListSheet({
  workspaceId,
  catalog,
  lists,
  onCreated,
  onClose,
}: {
  workspaceId: string;
  catalog: ListedCatalog;
  lists: EntryList[];
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  async function send(form: FormData) {
    setError(undefined);
    const answer = await createListAction(
      workspaceId,
      catalog,
      String(form.get("name")),
      String(form.get("copyOf") ?? ""),
    ).catch(() => ({ message: NO_ANSWER }));
    if ("message" in answer) return setError(answer.message);
    onCreated(answer.id);
    onClose();
  }
  return (
    <FormSheet
      title={`Neue ${WORDS[catalog].list}`}
      submit="Liste anlegen"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <Field
        label="Name der Liste"
        name="name"
        autoComplete="off"
        required
        data-autofocus
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <Select
        label="Beginnt mit"
        name="copyOf"
        empty="Vorlage"
        options={lists.map(({ id, name }) => ({
          id,
          name: `Kopie von „${name}“`,
        }))}
      />
    </FormSheet>
  );
}

function RenameListSheet({
  workspaceId,
  catalog,
  list,
  onClose,
}: {
  workspaceId: string;
  catalog: ListedCatalog;
  list: EntryList;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  async function send(form: FormData) {
    setError(undefined);
    const message = await renameListAction(
      workspaceId,
      catalog,
      list.id,
      list.version,
      String(form.get("name")),
    ).catch(() => NO_ANSWER);
    if (message) setError(message);
    else onClose();
  }
  return (
    <FormSheet
      title="Liste umbenennen"
      submit="Umbenennen"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <Field
        label="Name der Liste"
        name="name"
        autoComplete="off"
        required
        data-autofocus
        defaultValue={list.name}
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
    </FormSheet>
  );
}

/** Only those that the actor sees, and nothing about whether there are others. */
function UsingProjectsSheet({
  workspaceId,
  list,
  projects,
  onClose,
}: {
  workspaceId: string;
  list: EntryList;
  projects: ListProject[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const found = query.trim()
    ? new Set(findOptions(projects, query).map(({ id }) => id))
    : null;
  const shown = projects.filter(({ id }) => !found || found.has(id));
  return (
    <Sheet title={`Projekte mit „${list.name}“`} onClose={onClose}>
      {projects.length >= SEARCH_FROM && (
        <input
          type="search"
          aria-label="Projekte durchsuchen"
          placeholder="Suchen"
          autoComplete="off"
          data-autofocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={`${controlClass} w-full`}
        />
      )}
      {shown.length === 0 ? (
        <p className="text-muted text-sm">
          {found
            ? "Kein Projekt gefunden."
            : "Kein Projekt, das du siehst, nutzt diese Liste."}
        </p>
      ) : (
        <ul>
          {shown.map((project) => (
            <li key={project.id}>
              <Link
                href={projectPath(workspaceId, project.id)}
                prefetch={false}
                className="hover:bg-hover min-h-target flex items-center gap-2 rounded-[0.375rem] px-2 text-sm wrap-anywhere"
              >
                {project.name}
                {project.archived && (
                  <span className="text-muted text-xs">Archiviert</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
