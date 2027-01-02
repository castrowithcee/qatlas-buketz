"use client";

import {
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ENTRY_NAME_MAX_LENGTH,
  normalizeEntryName,
  rotatingColor,
  type Color,
} from "@/lib/catalogs/rules";
import { Button } from "./button";
import { COLOR_OPTIONS, ColorDot } from "./color";
import { controlClass } from "./control-class";
import { DragArea, DragHandle } from "./drag";
import type { Outcome, Refusal } from "./entry-table";
import { Menu, type MenuItem } from "./menu";
import { OptionSign } from "./option-sign";
import { Sheet } from "./sheet";
import { IconPanel } from "./symbol-sheet";

/** The values of a choice field: one line to add them, below it the list. */

export type ListedValue = {
  id: string;
  name: string;
  color: Color;
  icon: string | null;
  active: boolean;
  version: number;
};

export type NewValue = { name: string; color: Color; icon: string | null };

export type ValuePatch = {
  name?: string;
  color?: Color;
  icon?: string | null;
  active?: boolean;
  /** Behind this value, null is the front. */
  after?: string | null;
};

const FAILED = "Speichern fehlgeschlagen.";

/** The names that a typed or pasted text adds, with what was left out. */
function namesIn(text: string, taken: readonly string[]) {
  const seen = new Set(taken.map((name) => name.toLowerCase()));
  const names: string[] = [];
  const doubles: string[] = [];
  const tooLong: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    const name = normalizeEntryName(line);
    if (name === null) tooLong.push(line.trim());
    else if (seen.has(name.toLowerCase())) doubles.push(name);
    else {
      seen.add(name.toLowerCase());
      names.push(name);
    }
  }
  return { names, doubles, tooLong };
}

const quoted = (names: string[]) => names.map((name) => `„${name}“`).join(", ");

/** The values of an existing field, whose changes are sent at once with their version. */
export function SavedFieldValues({
  label,
  values,
  create,
  change,
  onDelete,
}: {
  label: string;
  values: ListedValue[];
  /** In place of "Entfernen", which only deactivates. */
  onDelete?: (value: ListedValue) => Outcome;
  /** Gets `name` and `color`. */
  create?: (form: FormData) => Outcome;
  /** Gets `optionId`, `version` and what changes: name, color, icon, after or active. */
  change?: (form: FormData) => Outcome;
}) {
  const formOf = (entries: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(entries)) form.set(name, value);
    return form;
  };
  return (
    <FieldValues
      label={label}
      values={values}
      onDelete={onDelete}
      onAdd={create && (({ name, color }) => create(formOf({ name, color })))}
      onChange={
        change &&
        (({ id }, patch, version) =>
          change(
            formOf({
              // Empty stands for none and for the front.
              ...Object.fromEntries(
                Object.entries(patch).map(([name, value]) => [
                  name,
                  String(value ?? ""),
                ]),
              ),
              optionId: id,
              version: String(version),
            }),
          ))
      }
    />
  );
}

/** What the form of `NewFieldValues` carries. */
export const carriedValues = (form: FormData, name = "options"): NewValue[] =>
  JSON.parse(String(form.get(name) ?? "[]")) as NewValue[];

/** The values of a field that does not exist yet. The form around it carries them as `name`. */
export function NewFieldValues({
  label = "Werte",
  name = "options",
}: {
  label?: string;
  name?: string;
}) {
  const [values, setValues] = useState<ListedValue[]>([]);
  const count = useRef(0);
  return (
    <FieldValues
      label={label}
      values={values}
      carry={name}
      onAdd={async (value) => {
        const id = `new-${++count.current}`;
        setValues((all) => [
          ...all,
          { ...value, id, active: true, version: 1 },
        ]);
      }}
      onChange={async ({ id }, { after, active, ...patch }) => {
        setValues((all) => {
          if (active === false) return all.filter((one) => one.id !== id);
          const changed = all.map((one) =>
            one.id === id ? { ...one, ...patch } : one,
          );
          if (after === undefined) return changed;
          const moved = changed.find((one) => one.id === id)!;
          const rest = changed.filter((one) => one.id !== id);
          rest.splice(rest.findIndex((one) => one.id === after) + 1, 0, moved);
          return rest;
        });
      }}
    />
  );
}

/** Without `onAdd` and `onChange` the list only shows. */
export function FieldValues({
  label,
  values,
  carry,
  onAdd,
  onChange,
  onDelete,
}: {
  label: string;
  values: ListedValue[];
  onDelete?: (value: ListedValue) => Outcome;
  /** Of a hidden input with the values and what is still typed. */
  carry?: string;
  onAdd?: (value: NewValue) => Outcome;
  onChange?: (
    value: ListedValue,
    patch: ValuePatch,
    version: number,
  ) => Outcome;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, showText] = useState("");
  /** What the field holds by now, drawn or not. */
  const typed = useRef("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");
  /** Refused, and no longer in the field. */
  const [left, setLeft] = useState<string[]>([]);
  /** Sent and not yet in the list. */
  const pending = useRef(new Set<string>());
  /** Keeps additions in their order. */
  const queue = useRef(Promise.resolve());
  const names = values.map(({ name }) => name);

  function setText(now: string) {
    typed.current = now;
    showText(now);
  }

  /** `remaining` stands in the field afterwards. */
  function add(entered: string, remaining = "") {
    const taken = [...names, ...pending.current];
    const found = namesIn(entered, taken);
    setText(remaining);
    setError("");
    setNote(
      [
        found.doubles.length > 0 && `${quoted(found.doubles)} gibt es schon.`,
        found.tooLong.length > 0 &&
          `Länger als ${ENTRY_NAME_MAX_LENGTH} Zeichen: ${quoted(found.tooLong)}.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
    const start = taken.length;
    for (const name of found.names) pending.current.add(name);
    queue.current = queue.current.then(async () => {
      for (const [at, name] of found.names.entries()) {
        let refusal: Refusal | void;
        try {
          refusal = await onAdd!({
            name,
            color: rotatingColor(start + at),
            icon: null,
          });
        } catch {
          refusal = { message: FAILED };
        }
        if (refusal) {
          const rest = found.names.slice(at);
          for (const one of rest) pending.current.delete(one);
          // A single one goes back to where it can be corrected, unless something else is typed there by now.
          if (rest.length === 1 && !typed.current) setText(rest[0]!);
          else setLeft((all) => [...all, ...rest]);
          setError(refusal.message);
          return;
        }
        pending.current.delete(name);
      }
      if (found.names.length > 0) {
        setAdded(`${quoted(found.names)} hinzugefügt.`);
      }
    });
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!/[\r\n]/.test(pasted)) return;
    event.preventDefault();
    const { selectionStart, selectionEnd } = event.currentTarget;
    add(
      text.slice(0, selectionStart ?? text.length) +
        pasted +
        text.slice(selectionEnd ?? text.length),
    );
  }

  const carried: NewValue[] = carry
    ? [
        ...values.map(({ name, color, icon }) => ({ name, color, icon })),
        ...namesIn(text, names).names.map((name, at) => ({
          name,
          color: rotatingColor(values.length + at),
          icon: null,
        })),
      ]
    : [];

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {onAdd ? (
        <label htmlFor={id} className="font-semibold">
          {label}
        </label>
      ) : (
        <span className="font-semibold">{label}</span>
      )}
      {carry && (
        <input type="hidden" name={carry} value={JSON.stringify(carried)} />
      )}
      {onAdd && (
        <input
          ref={input}
          id={id}
          value={text}
          autoComplete="off"
          placeholder="Wert tippen und Enter drücken"
          enterKeyHint="enter"
          className={`${controlClass} w-full`}
          onChange={(event) => setText(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            // The form around must not be sent.
            event.preventDefault();
            add(text);
          }}
        />
      )}
      <p role="status" className="text-muted empty:hidden">
        {note}
      </p>
      <p role="status" className="sr-only">
        {added}
      </p>
      {error && (
        <p role="alert" className="text-negative">
          {error}
        </p>
      )}
      {left.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-negative min-w-0 wrap-anywhere">
            Nicht hinzugefügt: {quoted(left)}
          </p>
          <Button
            onClick={() => {
              input.current!.focus();
              setLeft([]);
              add(left.join("\n"), text);
            }}
          >
            Erneut versuchen
          </Button>
          <Button
            look="quiet"
            onClick={() => {
              input.current!.focus();
              setLeft([]);
              setError("");
            }}
          >
            Verwerfen
          </Button>
        </div>
      )}
      {values.length > 0 && (
        <ValueList
          label={`${label}: Liste`}
          values={values}
          onChange={onChange}
          onDelete={onDelete}
          onRemoved={() => input.current?.focus()}
        />
      )}
    </div>
  );
}

function ValueList({
  label,
  values,
  onChange,
  onDelete,
  onRemoved,
}: {
  label: string;
  onDelete?: (value: ListedValue) => Outcome;
  values: ListedValue[];
  onChange?: Parameters<typeof FieldValues>[0]["onChange"];
  onRemoved: () => void;
}) {
  const list = useId();
  const rows = (
    <ul
      aria-label={label}
      className="divide-line border-line rounded-box divide-y border"
    >
      {values.map((value, at) => (
        <ValueRow
          key={value.id}
          value={value}
          others={values.filter((one) => one.id !== value.id)}
          up={at > 0 ? (values[at - 2]?.id ?? null) : undefined}
          down={values[at + 1]?.id}
          onChange={onChange}
          onDelete={onDelete}
          onRemoved={onRemoved}
        />
      ))}
    </ul>
  );
  if (!onChange) return rows;
  return (
    <DragArea
      onDrop={({ item, after }) => {
        const value = values.find((one) => one.id === item);
        if (value) void onChange(value, { after }, value.version);
      }}
    >
      <div data-drag-list={list}>{rows}</div>
    </DragArea>
  );
}

function ValueRow({
  value,
  others,
  up,
  down,
  onChange,
  onDelete,
  onRemoved,
}: {
  value: ListedValue;
  onDelete?: (value: ListedValue) => Outcome;
  others: ListedValue[];
  /** Where "up" leads: behind this one, null is the front, undefined nowhere. */
  up: string | null | undefined;
  down: string | undefined;
  onChange?: Parameters<typeof FieldValues>[0]["onChange"];
  onRemoved: () => void;
}) {
  /** What is typed instead of the stored name, and the version it is based on. */
  const [draft, setDraft] = useState<{ name: string; version: number }>();
  const [error, setError] = useState("");
  const [choosesIcon, setChoosesIcon] = useState(false);

  async function change(patch: ValuePatch, version = value.version) {
    setError("");
    try {
      const refusal = await onChange!(value, patch, version);
      if (refusal) setError(refusal.message);
      return refusal;
    } catch {
      setError(FAILED);
      return { message: FAILED } as Refusal;
    }
  }

  async function commit() {
    if (!draft) return;
    const name = normalizeEntryName(draft.name);
    if (name === value.name || !draft.name.trim()) return setDraft(undefined);
    if (name === null) {
      return setError(`Höchstens ${ENTRY_NAME_MAX_LENGTH} Zeichen.`);
    }
    if (others.some((one) => one.name.toLowerCase() === name.toLowerCase())) {
      setError(`„${name}“ gibt es schon.`);
      return setDraft(undefined);
    }
    const refusal = await change({ name }, draft.version);
    if (!refusal) return setDraft(undefined);
    if (refusal.version !== undefined) {
      setDraft({ name: draft.name, version: refusal.version });
    }
  }

  function onNameKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape" && draft) {
      // A sheet around stays open.
      event.preventDefault();
      event.stopPropagation();
      setDraft(undefined);
      setError("");
    }
  }

  const looks: MenuItem[] = [
    ...COLOR_OPTIONS.map(({ id, name }) => ({
      id,
      text: name,
      group: "Farbe",
      tile: true,
      checked: value.color === id,
      label: (
        <span className="flex size-full items-center justify-center">
          <ColorDot color={id} />
          <span className="sr-only">{name}</span>
        </span>
      ),
    })),
    {
      id: "icon",
      label: "Icon wählen",
      icon: "image",
      separated: true,
    },
  ];
  const actions: MenuItem[] = [
    ...(up !== undefined
      ? [{ id: "up", label: "Nach oben", icon: "up" as const }]
      : []),
    ...(down !== undefined
      ? [{ id: "down", label: "Nach unten", icon: "down" as const }]
      : []),
    ...(!value.active
      ? [{ id: "restore", label: "Wieder aktivieren", separated: true }]
      : onDelete
        ? []
        : [
            {
              id: "remove",
              label: "Entfernen",
              icon: "trash" as const,
              separated: true,
            },
          ]),
    ...(onDelete
      ? [
          {
            id: "delete",
            label: "Löschen",
            icon: "trash" as const,
            danger: true,
            separated: value.active,
          },
        ]
      : []),
  ];

  async function remove() {
    setError("");
    const refusal = await onDelete!(value);
    if (refusal) setError(refusal.message);
  }

  return (
    <li data-drag-item={value.id} className="px-1 py-1">
      <div className="flex min-w-0 items-center gap-1">
        {onChange && <DragHandle className="w-6" />}
        {onChange ? (
          <Menu
            label={`Farbe und Icon für ${value.name}`}
            look="quiet"
            items={looks}
            onSelect={(id) => {
              if (id === "icon") setChoosesIcon(true);
              else void change({ color: id as Color });
            }}
            className="min-h-target min-w-target justify-center"
          >
            <OptionSign color={value.color} icon={value.icon} />
            <span className="sr-only">Farbe und Icon für {value.name}</span>
          </Menu>
        ) : (
          <span className="flex size-6 items-center justify-center">
            <OptionSign color={value.color} icon={value.icon} />
          </span>
        )}
        {onChange ? (
          <input
            aria-label={`Name von ${value.name}`}
            value={draft?.name ?? value.name}
            autoComplete="off"
            maxLength={ENTRY_NAME_MAX_LENGTH}
            className={`${controlClass} min-w-0 flex-1 ${value.active ? "" : "text-muted"}`}
            onChange={(event) =>
              setDraft({
                name: event.target.value,
                version: draft?.version ?? value.version,
              })
            }
            onKeyDown={onNameKey}
            onBlur={() => void commit()}
          />
        ) : (
          <span className="min-w-0 flex-1 wrap-anywhere">{value.name}</span>
        )}
        {!value.active && (
          <span className="text-muted text-xs">deaktiviert</span>
        )}
        {onChange && (
          <span data-drag-menu>
            <Menu
              label={`Aktionen für ${value.name}`}
              look="quiet"
              items={actions}
              onSelect={(id) => {
                if (id === "up") void change({ after: up! });
                else if (id === "down") void change({ after: down! });
                else if (id === "restore") void change({ active: true });
                else if (id === "delete") void remove();
                else {
                  void change({ active: false });
                  onRemoved();
                }
              }}
            />
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="text-negative px-1">
          {error}
        </p>
      )}
      {choosesIcon && (
        <IconSheet
          value={value}
          onClose={() => setChoosesIcon(false)}
          onTake={(icon) => void change({ icon })}
        />
      )}
    </li>
  );
}

function IconSheet({
  value,
  onTake,
  onClose,
}: {
  value: ListedValue;
  onTake: (icon: string | null) => void;
  onClose: () => void;
}) {
  const [icon, setIcon] = useState(value.icon);
  // Outside of the form around, which must not send the choice of the icon.
  return createPortal(
    <Sheet
      title={`Icon für „${value.name}“`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            look="primary"
            onClick={() => {
              onClose();
              if (icon !== value.icon) onTake(icon);
            }}
          >
            Übernehmen
          </Button>
        </>
      }
    >
      <IconPanel
        draft={{ icon, showsImage: false }}
        isKept={false}
        onChoose={setIcon}
      />
    </Sheet>,
    document.body,
  );
}
