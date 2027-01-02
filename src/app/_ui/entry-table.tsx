"use client";

import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "./button";
import { Check, controlClass } from "./choice";
import { DataTable, type Column } from "./data-table";
import { DragArea, DragHandle } from "./drag";
import { Menu, type MenuItem } from "./menu";
import { Rename } from "./rename";
import { useFieldError } from "./field-error";

/** A named entry of a list that is managed in a table. */
export type TableEntry = {
  id: string;
  name: string;
  version: number;
  active?: boolean;
};

/** Why a change was not made; `version` is the current one after a conflict. */
export type Refusal = { message: string; version?: number };
export type Outcome = Promise<Refusal | void>;

export type EntryAction = MenuItem & { run: () => void | Outcome };

const FAILED = "Speichern fehlgeschlagen.";
export const DUPLICATE = "Diesen Namen gibt es schon.";

export const isTaken = (names: string[], name: string) =>
  names.some((other) => other.toLowerCase() === name.toLowerCase());

/**
 * Entries as a flat table: renaming in place, everything else in the menu of the row, the order
 * also by dragging. What a callback is not given for is not offered; with none the table only
 * shows.
 */
export function EntryTable<Row extends TableEntry>({
  label,
  nameTitle,
  rows,
  columns = [],
  icon,
  maxLength,
  rename,
  open,
  actions,
  move,
  setActive,
  remove,
  footer,
  changeable = () => true,
  filter,
  below,
  words = {
    off: "Deaktivieren",
    on: "Reaktivieren",
    note: "deaktiviert",
    hide: "Deaktivierte ausblenden",
  },
}: {
  label: string;
  nameTitle: string;
  rows: Row[];
  /** Beside the name. */
  columns?: Column<Row>[];
  /** Decorative sign before the name. */
  icon?: (row: Row) => ReactNode;
  maxLength?: number;
  /** Gets the version that was shown when the field opened. */
  rename?: (row: Row, name: string, version: number) => Outcome;
  /** What the name leads to where there is nothing to rename. */
  open?: (row: Row) => void;
  /** Items of the menu between renaming and moving. */
  actions?: (row: Row) => EntryAction[];
  /** Behind the entry `after`, null for the front. */
  move?: (row: Row, after: string | null) => Outcome;
  setActive?: (row: Row, active: boolean) => Outcome;
  remove?: (row: Row) => Outcome;
  /** Below the rows, such as a `NewEntryRow`. */
  footer?: ReactNode;
  /** The rows that `rename` and `setActive` are for. */
  changeable?: (row: Row) => boolean;
  /** Shows a part of the rows. Meanwhile nothing moves, the neighbours are not all there. */
  filter?: (row: Row) => boolean;
  /** Under the name. */
  below?: (row: Row) => ReactNode;
  /** What being inactive is called. */
  words?: { off: string; on: string; note: string; hide: string };
}) {
  const list = useId();
  const [hideInactive, setHideInactive] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  /** The version the change is based on, and the one a conflict reported. */
  const pinned = useRef({
    version: 0,
    current: undefined as number | undefined,
  });
  /** The name that gets the focus back after the field was closed with a key. */
  const refocus = useRef<string>(undefined);

  const inactive = rows.some((row) => row.active === false);
  // A row that is being renamed stays, so that what was typed does not vanish with it.
  const visible = rows.filter(
    (row) =>
      row.id === renaming?.id ||
      ((!hideInactive || row.active !== false) && (filter?.(row) ?? true)),
  );
  const movable = filter ? undefined : move;
  const indent = icon ? "pl-5" : "";
  function startRename(row: Row) {
    pinned.current = { version: row.version, current: undefined };
    setRenaming({ id: row.id, name: row.name });
  }
  const hasMenu = Boolean(rename || actions || move || setActive || remove);

  const report = (id: string, message: string) =>
    setErrors((all) => ({ ...all, [id]: message }));
  async function perform(id: string, run: () => void | Outcome) {
    report(id, "");
    try {
      const refusal = await run();
      if (refusal) report(id, refusal.message);
    } catch {
      report(id, FAILED);
    }
  }

  function itemsOf(row: Row): EntryAction[] {
    const at = visible.indexOf(row);
    const items: EntryAction[] = [];
    if (rename && changeable(row)) {
      items.push({
        id: "rename",
        label: "Umbenennen",
        icon: "edit",
        run: () => startRename(row),
      });
    }
    items.push(...(actions?.(row) ?? []));
    if (movable && at > 0) {
      items.push({
        id: "up",
        label: "Nach oben",
        icon: "up",
        separated: true,
        run: () => movable(row, visible[at - 2]?.id ?? null),
      });
    }
    if (movable && at < visible.length - 1) {
      items.push({
        id: "down",
        label: "Nach unten",
        icon: "down",
        separated: at === 0,
        run: () => movable(row, visible[at + 1]!.id),
      });
    }
    if (setActive && changeable(row)) {
      const active = row.active !== false;
      items.push({
        id: "active",
        label: active ? words.off : words.on,
        separated: true,
        run: () => setActive(row, !active),
      });
    }
    if (remove) {
      items.push({
        id: "delete",
        label: "Löschen",
        icon: "trash",
        danger: true,
        run: () => remove(row),
      });
    }
    return items;
  }

  function renderName(row: Row, usual: ReactNode) {
    const others = rows.filter((other) => other.id !== row.id);
    const renames = rename && changeable(row) ? rename : undefined;
    return (
      <div className="flex min-w-0 items-center">
        {movable && <DragHandle className="w-6" />}
        <div className="min-w-0 flex-1">
          {renaming?.id === row.id && renames ? (
            <div
              className="py-1"
              onKeyDownCapture={(event) => {
                if (event.key !== "Enter" && event.key !== "Escape") return;
                refocus.current = row.id;
                // Enter after a conflict was read decides for the typed name.
                const { current } = pinned.current;
                if (event.key === "Enter" && current !== undefined) {
                  pinned.current = { version: current, current: undefined };
                }
              }}
            >
              <Rename
                name={renaming.name}
                maxLength={maxLength}
                save={async (name) => {
                  const refusal = await renames(
                    row,
                    name,
                    pinned.current.version,
                  );
                  if (!refusal) return;
                  pinned.current.current = refusal.version;
                  return refusal.version === undefined
                    ? refusal.message
                    : `${refusal.message} Enter speichert deine Eingabe trotzdem, Escape verwirft sie.`;
                }}
                onClose={() => setRenaming(undefined)}
              />
              {row.version !== pinned.current.version && (
                <span className="text-muted block text-[0.8125rem] break-words">
                  Aktueller Name: {row.name}
                </span>
              )}
            </div>
          ) : (
            <span className={row.active === false ? "text-muted" : "text-fg"}>
              {renames || open ? (
                <button
                  type="button"
                  ref={(button) => {
                    if (!button || refocus.current !== row.id) return;
                    refocus.current = undefined;
                    if (document.activeElement === document.body) {
                      button.focus();
                    }
                  }}
                  onClick={() => (renames ? startRename(row) : open!(row))}
                  className="w-full text-left"
                >
                  {usual}
                </button>
              ) : (
                usual
              )}
            </span>
          )}
          {row.active === false && (
            <span className={`text-muted block text-[0.8125rem] ${indent}`}>
              {words.note}
            </span>
          )}
          {below?.(row)}
          {rename && (
            // Always there, so that a hint that appears is read out.
            <span
              role="status"
              className={`text-muted block text-[0.8125rem] font-normal ${indent}`}
            >
              {isTaken(
                others.map((other) => other.name),
                row.name,
              ) && DUPLICATE}
            </span>
          )}
          {errors[row.id] && (
            <span role="alert" className="text-negative block pb-1 text-sm">
              {errors[row.id]}
            </span>
          )}
        </div>
      </div>
    );
  }

  const table = (
    <DataTable
      label={label}
      head={{ id: "name", title: nameTitle }}
      name={(row) => row.name}
      icon={icon}
      columns={columns}
      groups={[{ key: "all", rows: visible, footer }]}
      renderName={renderName}
      rowData={movable && ((row) => ({ "data-drag-item": row.id }))}
      menu={
        hasMenu
          ? (row) => {
              const items = itemsOf(row);
              return (
                <span data-drag-menu className="noscript:hidden">
                  <Menu
                    label={`Aktionen für ${row.name}`}
                    items={items}
                    onSelect={(id) => {
                      const item = items.find((one) => one.id === id)!;
                      void perform(row.id, item.run);
                    }}
                    look="quiet"
                  />
                </span>
              );
            }
          : undefined
      }
    />
  );

  return (
    <div className="flex flex-col gap-1">
      {inactive && (
        <div className="noscript:hidden">
          <Check
            checked={hideInactive}
            onChange={(event) => setHideInactive(event.target.checked)}
          >
            {words.hide}
          </Check>
        </div>
      )}
      {visible.length === 0 && !footer ? (
        <p className="text-muted text-sm">Keine.</p>
      ) : movable ? (
        <DragArea
          onDrop={({ item, after }) => {
            const row = rows.find((one) => one.id === item);
            if (row) void perform(row.id, () => movable(row, after));
          }}
        >
          <div data-drag-list={list}>{table}</div>
        </DragArea>
      ) : (
        table
      )}
    </div>
  );
}

/**
 * The row of a new entry with an open name, for the `footer` of an `EntryTable`. It stays for the
 * next one; further inputs are its children and are sent with the name.
 */
export function NewEntryRow({
  maxLength,
  taken,
  add,
  onClose,
  children,
}: {
  maxLength?: number;
  /** Names that are there, for the hint about a duplicate. */
  taken: string[];
  add: (form: FormData) => Outcome;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const needed = useFieldError({ "aria-invalid": error ? true : undefined });
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);

  function close() {
    onClose();
    if (before.current instanceof HTMLElement) before.current.focus();
  }
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entered = name.trim();
    if (!entered || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setDone("");
    try {
      const refusal = await add(form);
      if (refusal) setError(refusal.message);
      else {
        setDone(
          `„${entered}“ angelegt.${isTaken(taken, entered) ? ` ${DUPLICATE}` : ""}`,
        );
        setName("");
        input.current?.focus();
      }
    } catch {
      setError(FAILED);
    }
    setBusy(false);
  }
  return (
    <form
      onSubmit={send}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // A sheet around the row stays open.
        event.stopPropagation();
        // While the input method composes, Escape belongs to it.
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        close();
      }}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-end gap-2">
        <input
          ref={(element) => {
            input.current = element;
            if (!element || before.current) return;
            before.current = document.activeElement;
            element.focus();
          }}
          name="name"
          data-autofocus
          aria-label="Name des neuen Eintrags"
          placeholder="Name"
          autoComplete="off"
          required
          maxLength={maxLength}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={`${controlClass} flex-1 basis-40`}
          {...needed.control}
        />
        {children}
        <Button type="submit" look="primary" aria-busy={busy}>
          Anlegen
        </Button>
        <Button onClick={close}>Abbrechen</Button>
      </div>
      {needed.error}
      {error && (
        <span role="alert" className="text-negative text-sm">
          {error}
        </span>
      )}
      <span role="status" className="text-muted text-sm">
        {done}
      </span>
    </form>
  );
}
