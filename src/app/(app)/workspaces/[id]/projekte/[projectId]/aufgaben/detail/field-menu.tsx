"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { Field, Notice } from "@/app/_ui/form";
import { carriedValues, NewFieldValues } from "@/app/_ui/field-values";
import { typeSign } from "@/app/_ui/field-table";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Icon } from "@/app/_ui/icons";
import type { Option } from "@/app/_ui/option";
import { OptionPopover } from "@/app/_ui/option-popover";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import { hasOptions, type FieldType } from "@/lib/fields/value";
import type { Control } from "../values";
import { addTaskFieldAction, type NewTaskField } from "./field-menu-actions";

export type FieldTargetProject = {
  id: string;
  name: string;
  /** Fields that the project does not use yet and could take over. */
  adoptable: { id: string; name: string; type: FieldType; own: boolean }[];
};

const TYPES = Object.entries(FIELD_TYPE_LABELS).map(([id, name]) => ({
  id,
  name,
  sign: typeSign(id as FieldType),
}));

const GROUPS = {
  builtIn: "Angaben",
  workspace: "Felder des Workspace",
  project: "Felder des Projekts",
};

/**
 * "Feld": everything about the task that is still empty and, for who manages a project of it, the
 * ways to take over or make another field.
 */
export function FieldMenu({
  taskId,
  projectId,
  empty,
  projects,
  onFill,
  onAdded,
}: {
  taskId: string;
  projectId: string;
  /** What is empty at the task. */
  empty: Pick<Control, "name" | "label" | "field">[];
  /** Those the actor manages. */
  projects: FieldTargetProject[];
  onFill: (name: string) => void;
  onAdded: (name: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const [isNew, setNew] = useState(false);
  const [error, setError] = useState<string>();
  if (empty.length === 0 && projects.length === 0) return null;
  const several = projects.length > 1;
  const groupOf = (isOwn?: boolean) =>
    isOwn ? GROUPS.project : GROUPS.workspace;
  const adoptable = projects.flatMap(({ id, name, adoptable }) =>
    adoptable.map((field) => ({
      projectId: id,
      fieldId: field.id,
      option: {
        id: `adopt:${id}:${field.id}`,
        name: field.name,
        sign: typeSign(field.type),
        detail: several ? `Neu in ${name}` : "Neu im Projekt",
        group: groupOf(field.own),
      },
    })),
  );
  const fields: Option[] = [
    ...empty.map(({ name, label, field }) => ({
      id: name,
      name: label,
      sign: field && typeSign(field.type),
      group: field ? groupOf(field.own) : GROUPS.builtIn,
    })),
    ...adoptable.map(({ option }) => option),
  ];
  const options: Option[] = [
    ...Object.values(GROUPS).flatMap((group) =>
      fields.filter((option) => option.group === group),
    ),
    ...(projects.length > 0
      ? [{ id: "new", name: "Neues Feld", sign: <Icon name="plus" /> }]
      : []),
  ];

  function close() {
    const active = document.activeElement;
    // Whoever pressed somewhere else keeps the focus there.
    if (!active || active === document.body || active.closest("[popover]")) {
      trigger.current!.focus();
    }
    setOpen(false);
  }

  async function add(target: string, input: NewTaskField) {
    setError(undefined);
    const answer = await addTaskFieldAction(target, taskId, input).catch(
      () => null,
    );
    if (answer?.status !== "added") {
      setError(
        answer?.message ??
          "Der Server hat nicht geantwortet. Versuche es erneut.",
      );
      return;
    }
    // The sheet has given the focus back before the new field takes it.
    flushSync(() => setNew(false));
    onAdded(answer.name);
  }

  function pick(id: string) {
    setError(undefined);
    if (id === "new") return setNew(true);
    const adopted = adoptable.find(({ option }) => option.id === id);
    if (adopted) {
      void add(adopted.projectId, { fieldId: adopted.fieldId });
    } else onFill(id);
  }

  return (
    <div className="flex flex-col items-start noscript:hidden">
      <Button
        ref={trigger}
        look="quiet"
        icon="plus"
        className="-ml-3"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setOpen(true)}
      >
        Feld
      </Button>
      {isOpen && (
        <OptionPopover
          label="Feld hinzufügen"
          options={options}
          chosen={[]}
          anchor={() => trigger.current!.getBoundingClientRect()}
          onClose={close}
          onPick={pick}
        />
      )}
      {error && !isNew && <Notice tone="error">{error}</Notice>}
      {isNew && (
        <NewFieldSheet
          projects={projects}
          current={projectId}
          error={error}
          onSend={add}
          onClose={() => {
            setNew(false);
            setError(undefined);
          }}
        />
      )}
    </div>
  );
}

function NewFieldSheet({
  projects,
  current,
  error,
  onSend,
  onClose,
}: {
  projects: FieldTargetProject[];
  current: string;
  error: string | undefined;
  onSend: (projectId: string, input: NewTaskField) => Promise<void>;
  onClose: () => void;
}) {
  const [type, setType] = useState<FieldType>("text");
  const [target, setTarget] = useState(
    projects.some(({ id }) => id === current) ? current : projects[0]!.id,
  );
  return (
    <FormSheet
      title="Neues Feld"
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={(form) =>
        onSend(target, {
          name: String(form.get("name")),
          type,
          options: carriedValues(form),
        })
      }
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <Select
        label="Art"
        name="type"
        options={TYPES}
        value={type}
        onChange={(event) => setType(event.target.value as FieldType)}
      />
      {hasOptions(type) && <NewFieldValues />}
      {projects.length > 1 ? (
        <Select
          label="Gilt für Projekt"
          name="project"
          options={projects.map(({ id, name }) => ({ id, name }))}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
        />
      ) : (
        <p className="text-muted">Gilt für das Projekt {projects[0]!.name}.</p>
      )}
    </FormSheet>
  );
}
