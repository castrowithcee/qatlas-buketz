"use client";

import { useId, useState, useTransition } from "react";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { Select } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { SettingRow } from "@/app/_ui/setting";
import type { ListChoice } from "@/lib/catalogs/lists";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  editLabel,
  ListSheet,
  type ManagedList,
} from "../../../kataloge/list-sheet";
import { DeleteListSheet } from "../../../kataloge/delete-list-sheet";
import { addOwnListAction, makeDefaultListAction } from "./list-actions";
import { SwitchListSheet } from "./switch-list-sheet";

const LABELS = { statuses: "Statusliste", "task-types": "Typenliste" } as const;

/** The list of statuses or types that the project uses: another one, its entries, one of its own. */
export function ListSetting({
  workspaceId,
  project,
  list,
  choices,
  canManageWorkspace,
}: {
  workspaceId: string;
  project: { id: string; name: string };
  /** The one that applies. */
  list: ManagedList;
  /** Those to choose from, the default one of the workspace in front. */
  choices: ListChoice[];
  /** Whether the actor may manage the lists of the workspace. */
  canManageWorkspace: boolean;
}) {
  const id = useId();
  const { catalog } = list;
  const label = LABELS[catalog];
  const [open, setOpen] = useState<"edit" | "default">();
  /** The list whose preview is shown. */
  const [next, setNext] = useState<string>();
  /** An own list that the project left behind. */
  const [gone, setGone] = useState<ListChoice>();
  const [error, setError] = useState<string>();
  const [isAdding, startAdding] = useTransition();
  const used = choices.find((choice) => choice.id === list.id);

  const items: MenuItem[] = [
    { id: "edit", label: editLabel(catalog), icon: "edit" },
  ];
  if (!choices.some(({ isOwn }) => isOwn)) {
    items.push({ id: "own", label: "Eigene Liste anlegen", icon: "plus" });
  }
  if (used?.isOwn && canManageWorkspace) {
    items.push({
      ...{ id: "default", icon: "layers" },
      label: "Zum Standard des Workspace machen",
    });
  }

  const unused = choices.filter(
    (choice) => choice.isOwn && choice.id !== list.id,
  );
  for (const choice of unused) {
    items.push({
      ...{ id: `delete:${choice.id}`, icon: "trash", danger: true },
      label: `Ungenutzte eigene Liste „${choice.name}“ löschen`,
    });
  }

  function onSelect(item: string) {
    setError(undefined);
    const left = unused.find((choice) => item === `delete:${choice.id}`);
    if (left) return setGone(left);
    if (item !== "own") return setOpen(item as "edit" | "default");
    if (isAdding) return;
    startAdding(async () => {
      const message = await addOwnListAction(
        workspaceId,
        project.id,
        catalog,
        project.name,
      ).catch(() => NO_ANSWER);
      startAdding(() => setError(message ?? undefined));
    });
  }

  return (
    <SettingRow label={label} labelFor={id}>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <Select
            id={id}
            label={label}
            hideLabel
            value={list.id}
            aria-busy={isAdding}
            options={choices.map(({ id, name, isOwn, isDefault }) => ({
              ...{ id, name },
              detail: isOwn
                ? "Eigene Liste"
                : isDefault
                  ? "Standard"
                  : undefined,
            }))}
            onChange={({ target }) => {
              setError(undefined);
              setNext(target.value);
            }}
          />
        </div>
        <span className="noscript:hidden">
          <Menu
            label={`Aktionen für ${label}`}
            look="quiet"
            items={items}
            onSelect={onSelect}
          />
        </span>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {open === "edit" && (
        <ListSheet
          workspaceId={workspaceId}
          list={list}
          onClose={() => setOpen(undefined)}
        />
      )}
      {open === "default" && used && (
        <DefaultListSheet
          workspaceId={workspaceId}
          catalog={catalog}
          list={used}
          name={
            choices.some(({ isOwn, name }) => !isOwn && name === used.name)
              ? project.name
              : used.name
          }
          onClose={() => setOpen(undefined)}
        />
      )}
      {gone && (
        <DeleteListSheet
          workspaceId={workspaceId}
          catalog={catalog}
          list={gone}
          onClose={() => setGone(undefined)}
        >
          <p>
            Das Projekt nutzt diese Liste nicht. Sie wird mit ihren Einträgen
            gelöscht.
          </p>
        </DeleteListSheet>
      )}
      {next !== undefined && (
        <SwitchListSheet
          projectId={project.id}
          catalog={catalog}
          listId={next}
          entries={list.entries}
          onClose={() => setNext(undefined)}
        />
      )}
    </SettingRow>
  );
}

/** Says first what it does. */
function DefaultListSheet({
  workspaceId,
  catalog,
  list,
  name,
  onClose,
}: {
  workspaceId: string;
  catalog: ManagedList["catalog"];
  list: ListChoice;
  /** Proposed, so that no two lists of the workspace are called the same. */
  name: string;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  async function send(form: FormData) {
    setError(undefined);
    const message = await makeDefaultListAction(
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
      title="Zum Standard des Workspace machen"
      submit="Zum Standard machen"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <p className="wrap-anywhere">
        Die Liste gehört dann dem ganzen Workspace und neue Projekte beginnen
        mit ihr, dieses Projekt nutzt sie weiter, und alle anderen behalten
        ihre.
      </p>
      <Field
        label="Name der Liste"
        name="name"
        autoComplete="off"
        required
        defaultValue={name}
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
    </FormSheet>
  );
}
