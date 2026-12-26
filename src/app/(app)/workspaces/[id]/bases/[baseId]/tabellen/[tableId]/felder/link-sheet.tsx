"use client";

import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Check, Segmented } from "@/app/_ui/choice";
import { DeleteBaseSheet } from "@/app/_ui/delete-base";
import { Field, Notice, TextArea } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { PickMenu } from "@/app/_ui/pick-menu";
import type { LinkFieldEditing, LinkTargetTable } from "@/lib/bases";
import { BASE_DESCRIPTION_MAX_LENGTH } from "@/lib/bases/rules";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  createBaseFieldAction,
  loadLinkFieldAction,
  loadLinkTargetsAction,
  saveLinkFieldAction,
  type LinkFieldInput,
  type LinkFieldState,
} from "../../../../field-actions";
import type { FieldText } from "./formula-sheet";
import type { Place } from "./types";

const NAMED = {
  task: { name: "Aufgaben", one: "eine Aufgabe", several: "mehrere Aufgaben" },
  project: {
    name: "Projekte",
    one: "ein Projekt",
    several: "mehrere Projekte",
  },
  page: { name: "Seiten", one: "eine Seite", several: "mehrere Seiten" },
};
const WITH = {
  task: ["einer Aufgabe", "mehreren Aufgaben"],
  project: ["einem Projekt", "mehreren Projekten"],
  page: ["einer Seite", "mehreren Seiten"],
};
type Kind = keyof typeof NAMED;
const isKind = (target: string): target is Kind => target in NAMED;

const NO_ANSWER = "Speichern fehlgeschlagen.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";

/** What the choice means, without inflecting the names of the tables. */
export function linkSentence(input: {
  from: string;
  /** A table name, or the kind of what is no table. */
  to: { table: string } | { kind: Kind };
  multiple: boolean;
  /** Whether several entries may name the same target. */
  shared: boolean;
}) {
  const { from, to, multiple, shared } = input;
  if ("kind" in to) {
    return `Jeder Eintrag in „${from}“ kann mit ${WITH[to.kind][multiple ? 1 : 0]} verknüpft sein.`;
  }
  const first = `Jeder Eintrag in „${from}“ kann mit ${multiple ? "mehreren Einträgen" : "einem Eintrag"} in „${to.table}“ verknüpft sein`;
  return `${first}, und jeder Eintrag in „${to.table}“ mit ${shared ? "mehreren" : "höchstens einem"} in „${from}“.`;
}

const reasonOf = (table: LinkTargetTable) =>
  table.otherSide === "ok"
    ? null
    : table.otherSide === "archived"
      ? `Die Base „${table.baseName}“ ist archiviert.`
      : table.otherSide === "protected"
        ? `Die Base „${table.baseName}“ ist gesperrt.`
        : `In der Base „${table.baseName}“ darfst du keine Felder anlegen.`;

function Problem({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="text-negative">
      {children}
    </p>
  );
}

const problemAt = (isAt: boolean, id: string) =>
  isAt ? { "aria-invalid": true, "aria-describedby": id } : {};

/** Loads once. Null: refused, undefined: still on its way. */
function useLoaded<T>(load: () => Promise<T | null>) {
  const [value, setValue] = useState<T | null>();
  const run = useEffectEvent(load);
  useEffect(() => {
    let isOpen = true;
    void run()
      .catch(() => null)
      .then((loaded) => {
        if (isOpen) setValue(loaded);
      });
    return () => {
      isOpen = false;
    };
  }, []);
  return value;
}

function Amount({
  label,
  value,
  one,
  several,
  onChange,
  problem,
}: {
  label: string;
  value: boolean;
  one: string;
  several: string;
  onChange: (value: boolean) => void;
  problem?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Segmented
        label={label}
        name="multiple"
        value={value ? "true" : "false"}
        onChange={(id) => onChange(id === "true")}
        options={[
          { id: "false", label: one },
          { id: "true", label: several },
        ]}
      />
      {problem && <Problem id="link-multiple">{problem}</Problem>}
    </div>
  );
}

/** A new link field, from the fields of a table or from the relations of the base. */
export function CreateLinkSheet({
  place,
  title,
  after,
  text,
  onText,
  head,
  focusName = true,
  onClose,
  onCreated,
}: {
  place: Place;
  title: string;
  after?: string;
  text: FieldText;
  onText: (text: FieldText) => void;
  /** The choice of the type, or of the table that the link starts at. */
  head: (tables: LinkTargetTable[]) => ReactNode;
  /** False when the focus belongs to something in `head`. */
  focusName?: boolean;
  onClose: () => void;
  onCreated: (fieldId: string) => void;
}) {
  const tables = useLoaded(() => loadLinkTargetsAction(place));
  const [chosen, setChosen] = useState<string>();
  const [multiple, setMultiple] = useState(true);
  const [mirror, setMirror] = useState(true);
  const [otherMultiple, setOtherMultiple] = useState(true);
  /** Null: the name of the own table. */
  const [otherName, setOtherName] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; at?: string }>();

  const own = tables?.find(({ id }) => id === place.tableId);
  const target =
    chosen ??
    tables?.find(({ id }) => id !== place.tableId)?.id ??
    place.tableId;
  const table = tables?.find(({ id }) => id === target);
  const reason = table ? reasonOf(table) : null;
  const mirrored = !!table && !reason && mirror;
  const back = otherName ?? own?.name ?? "";

  return (
    <FormSheet
      title={title}
      submit={tables ? "Anlegen" : null}
      error={error?.at ? undefined : error?.message}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        for (const [name, value] of Object.entries({
          ...place,
          type: "link",
          target,
          multiple: String(multiple),
          mirror: String(mirrored),
          otherName: back,
          otherMultiple: String(otherMultiple),
          ...(after && { after }),
        })) {
          form.set(name, value);
        }
        const state = await createBaseFieldAction(null, form).catch(() => null);
        if (state?.fieldId) onCreated(state.fieldId);
        else setError({ message: state?.message ?? NO_ANSWER, at: state?.at });
      }}
    >
      {head(tables ?? [])}
      <Field
        label="Name des Felds"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
        value={text.name}
        onChange={(event) => onText({ ...text, name: event.target.value })}
        data-autofocus={focusName ? "" : undefined}
        {...problemAt(error?.at === "name", "link-name")}
      />
      {error?.at === "name" && (
        <Problem id="link-name">{error.message}</Problem>
      )}
      {tables === undefined && <p>Wird geladen…</p>}
      {tables === null && <Notice tone="error">{FORBIDDEN}</Notice>}
      {tables && (
        <>
          <PickMenu
            label="Ziel"
            value={target}
            onChange={setChosen}
            items={[
              ...tables.map(({ id, name, baseName }) => ({
                id,
                label: baseName ? `${name} (${baseName})` : name,
                group: baseName ? `Base ${baseName}` : "Diese Base",
              })),
              ...Object.entries(NAMED).map(([id, { name }]) => ({
                id,
                label: name,
                group: "Außerhalb der Bases",
              })),
            ]}
          />
          <Amount
            label={`Ein Eintrag aus ${own?.name ?? ""} verweist auf`}
            value={multiple}
            onChange={setMultiple}
            one={isKind(target) ? NAMED[target].one : "einen Eintrag"}
            several={
              isKind(target) ? NAMED[target].several : "mehrere Einträge"
            }
          />
          {table && (
            <>
              <Check
                checked={mirrored}
                disabled={!!reason}
                onChange={(event) => setMirror(event.target.checked)}
              >
                Am anderen Ende zeigen
              </Check>
              {reason && <p className="text-muted">{reason}</p>}
              {mirrored && (
                <>
                  <Field
                    label="Name am anderen Ende"
                    autoComplete="off"
                    required
                    maxLength={ENTRY_NAME_MAX_LENGTH}
                    value={back}
                    onChange={(event) => setOtherName(event.target.value)}
                    {...problemAt(error?.at === "otherName", "link-other")}
                  />
                  {error?.at === "otherName" && (
                    <Problem id="link-other">{error.message}</Problem>
                  )}
                  <Check
                    checked={otherMultiple}
                    onChange={(event) => setOtherMultiple(event.target.checked)}
                  >
                    Auch dort dürfen mehrere stehen
                  </Check>
                </>
              )}
            </>
          )}
          <p aria-live="polite" className="text-muted">
            {linkSentence({
              from: own?.name ?? "",
              to: isKind(target)
                ? { kind: target }
                : { table: table?.name ?? "" },
              multiple,
              // Without a field there nothing limits how many name one entry.
              shared: !mirrored || otherMultiple,
            })}
          </p>
          <TextArea
            label="Beschreibung"
            name="description"
            rows={2}
            value={text.description}
            onChange={(event) =>
              onText({ ...text, description: event.target.value })
            }
            maxLength={BASE_DESCRIPTION_MAX_LENGTH}
          />
        </>
      )}
    </FormSheet>
  );
}

type EditProps = {
  place: Place;
  fieldId: string;
  title: string;
  focusDescription?: boolean;
  /** Offers to take the link away. */
  removable?: boolean;
  onClose: () => void;
};

export function EditLinkSheet(props: EditProps) {
  const loaded = useLoaded(() =>
    loadLinkFieldAction(props.place, props.fieldId),
  );
  if (loaded) return <LoadedLinkSheet {...props} opened={loaded} />;
  return (
    <FormSheet
      title={props.title}
      submit={null}
      error={loaded === null ? FORBIDDEN : undefined}
      onClose={props.onClose}
      onSend={async () => {}}
    >
      {loaded === undefined && <p>Wird geladen…</p>}
    </FormSheet>
  );
}

function LoadedLinkSheet({
  place,
  fieldId,
  title,
  focusDescription,
  removable,
  onClose,
  opened: first,
}: EditProps & { opened: LinkFieldEditing }) {
  // What the person saw when they opened it; only what differs from it is sent.
  const [opened, setOpened] = useState(first);
  const [name, setName] = useState(first.name);
  const [description, setDescription] = useState(first.description);
  const [multiple, setMultiple] = useState(first.multiple);
  const [otherName, setOtherName] = useState(first.other?.name ?? "");
  const [otherMultiple, setOtherMultiple] = useState(
    first.other?.multiple ?? true,
  );
  const [refused, setRefused] = useState<LinkFieldState>();
  const [isRemoving, setRemoving] = useState(false);
  const { kind, target, other } = opened;
  const error = refused?.status === "refused" ? refused : undefined;
  const locked = target ? reasonOf(target) : null;
  const goal = isKind(kind)
    ? NAMED[kind].name
    : target
      ? target.baseName
        ? `${target.name} (${target.baseName})`
        : target.name
      : "Keine Berechtigung";

  if (isRemoving) {
    return (
      <DeleteBaseSheet
        target={{
          kind: "field",
          baseId: place.baseId,
          tableId: place.tableId,
          fieldId,
          version: opened.version,
        }}
        name={opened.name}
        onClose={onClose}
      />
    );
  }
  return (
    <FormSheet
      title={title}
      submit="Übernehmen"
      error={error?.at ? undefined : error?.message}
      onClose={onClose}
      onSend={async () => {
        setRefused(undefined);
        const input: LinkFieldInput = { own: { version: opened.version } };
        if (name !== opened.name) input.own.name = name;
        if (description !== opened.description) {
          input.own.description = description;
        }
        if (multiple !== opened.multiple) input.own.multiple = multiple;
        if (other && !locked) {
          const change = {
            ...(otherName !== other.name && { name: otherName }),
            ...(otherMultiple !== other.multiple && {
              multiple: otherMultiple,
            }),
          };
          if (Object.keys(change).length) {
            input.other = { version: other.version, ...change };
          }
        }
        if (Object.keys(input.own).length === 1 && !input.other) {
          return onClose();
        }
        const state = await saveLinkFieldAction(place, fieldId, input).catch(
          (): LinkFieldState => ({ status: "refused", message: NO_ANSWER }),
        );
        if (state.status === "saved") return onClose();
        setRefused(state);
        // The next send is based on what is stored now.
        setOpened((now) => ({
          ...now,
          ...(state.ownSaved && {
            name,
            description,
            multiple,
          }),
          version: state.versions?.own ?? now.version,
          other: now.other && {
            ...now.other,
            version: state.versions?.other ?? now.other.version,
          },
        }));
      }}
    >
      {error?.ownSaved && (
        <p role="status">Das Feld selbst ist schon gespeichert.</p>
      )}
      <Field
        label="Name des Felds"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
        value={name}
        onChange={(event) => setName(event.target.value)}
        data-autofocus={focusDescription ? undefined : ""}
        {...problemAt(error?.at === "name", "link-name")}
      />
      {error?.at === "name" && (
        <Problem id="link-name">{error.message}</Problem>
      )}
      <p>
        <span className="text-muted">Ziel:</span> {goal}
      </p>
      <p className="text-muted">
        Ziel und Typ stehen fest. Lege für anderes ein neues Feld an.
      </p>
      <Amount
        label={`Ein Eintrag aus ${opened.tableName} verweist auf`}
        value={multiple}
        onChange={setMultiple}
        one={isKind(kind) ? NAMED[kind].one : "einen Eintrag"}
        several={isKind(kind) ? NAMED[kind].several : "mehrere Einträge"}
        problem={error?.at === "multiple" ? error.message : undefined}
      />
      {other && !locked && (
        <>
          <Field
            label="Name am anderen Ende"
            autoComplete="off"
            required
            maxLength={ENTRY_NAME_MAX_LENGTH}
            value={otherName}
            onChange={(event) => setOtherName(event.target.value)}
            {...problemAt(error?.at === "otherName", "link-other")}
          />
          {error?.at === "otherName" && (
            <Problem id="link-other">{error.message}</Problem>
          )}
          <Check
            checked={otherMultiple}
            onChange={(event) => setOtherMultiple(event.target.checked)}
            {...problemAt(error?.at === "otherMultiple", "link-other-multiple")}
          >
            Auch dort dürfen mehrere stehen
          </Check>
          {error?.at === "otherMultiple" && (
            <Problem id="link-other-multiple">{error.message}</Problem>
          )}
        </>
      )}
      {other && locked && (
        <p className="text-muted">
          Am anderen Ende: „{other.name}“. {locked}
        </p>
      )}
      {!other && !isKind(kind) && target && (
        <p className="text-muted">
          Am anderen Ende ist nichts sichtbar. Das lässt sich nachträglich nicht
          ändern.
        </p>
      )}
      {(isKind(kind) || target) && (
        <p aria-live="polite" className="text-muted">
          {linkSentence({
            from: opened.tableName,
            to: isKind(kind) ? { kind } : { table: target!.name },
            multiple,
            shared: !other || otherMultiple,
          })}
        </p>
      )}
      <TextArea
        label="Beschreibung"
        rows={2}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        data-autofocus={focusDescription ? "" : undefined}
        maxLength={BASE_DESCRIPTION_MAX_LENGTH}
      />
      {removable && (
        <Button
          look="danger"
          className="self-start"
          onClick={() => setRemoving(true)}
        >
          Lösen
        </Button>
      )}
    </FormSheet>
  );
}
