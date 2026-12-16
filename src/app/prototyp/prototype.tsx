"use client";

import { useState, type ReactNode } from "react";
import { Actor } from "../_ui/actor";
import { Button } from "../_ui/button";
import { Segmented } from "../_ui/choice";
import type { FilterValue } from "../_ui/filter";
import { Icon, type IconName } from "../_ui/icons";
import { Sheet } from "../_ui/sheet";
import { ThemeSwitch } from "../_ui/theme-switch";
import { PROJECT, WORKSPACE } from "./data";
import { Documents } from "./documents";
import { FieldEditor } from "./field-editor";
import { StoreProvider, usePrototype, type Role } from "./store";
import { TaskArea } from "./task-area";
import { TaskPanel } from "./task-panel";
import { useWide } from "./use-wide";

export function Prototype() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}

function Mark() {
  return (
    <span
      aria-hidden="true"
      className="bg-accent text-accent-fg inline-flex size-7 shrink-0 items-center justify-center rounded-md text-base font-bold"
    >
      B
    </span>
  );
}

function Settings() {
  const { role, setRole, serverFails, setServerFails } = usePrototype();
  return (
    <>
      <Segmented<Role>
        label="Ansicht als"
        showLabel
        value={role}
        options={[
          { id: "manager", label: "Verwalterin" },
          { id: "reader", label: "Leserin" },
        ]}
        onChange={setRole}
      />
      <Segmented
        label="Server im Prototyp"
        showLabel
        value={serverFails ? "fails" : "answers"}
        options={[
          { id: "answers", label: "Antwortet" },
          { id: "fails", label: "Fällt aus" },
        ]}
        onChange={(id) => setServerFails(id === "fails")}
      />
      <ThemeSwitch />
      <p className="text-muted text-xs">
        Beispieldaten. Nichts wird gespeichert, Neuladen setzt alles zurück.
      </p>
    </>
  );
}

function Shell() {
  const { place, go, canEdit, me, message, setMessage, tasks } = usePrototype();
  const wide = useWide();
  const [filter, setFilter] = useState<FilterValue>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const view = place.ansicht ?? "liste";
  const area =
    view === "dokumente" || (view === "felder" && canEdit) ? view : "aufgaben";
  const task = tasks.find((t) => t.id === place.aufgabe);

  const areas: { id: string; name: string; icon: IconName }[] = [
    { id: "aufgaben", name: "Aufgaben", icon: "tasks" },
    { id: "dokumente", name: "Dokumente", icon: "document" },
    ...(canEdit
      ? [{ id: "felder", name: "Felder", icon: "fields" } as const]
      : []),
  ];
  const open = (id: string) =>
    go({
      ansicht: id === "aufgaben" ? undefined : id,
      aufgabe: undefined,
      dokument: undefined,
      modus: undefined,
    });
  const links = (className: string, activeClass: string): ReactNode =>
    areas.map(({ id, name, icon }) => (
      <button
        key={id}
        type="button"
        aria-current={area === id ? "page" : undefined}
        onClick={() => open(id)}
        className={`${className} ${area === id ? activeClass : "text-muted"}`}
      >
        <Icon name={icon} className="size-5 lg:size-4" />
        {name}
      </button>
    ));

  return (
    <div
      className={`bg-ground min-h-dvh lg:grid ${task ? "lg:grid-cols-[16rem_minmax(0,1fr)_minmax(24rem,30rem)]" : "lg:grid-cols-[16rem_minmax(0,1fr)]"}`}
    >
      {/* Phone: the open task covers the page, so nothing behind it may take focus. */}
      <div className="contents" inert={!!task && !wide}>
        <aside className="border-line sticky top-0 hidden h-dvh flex-col gap-6 overflow-y-auto border-r p-4 lg:flex">
          <div className="flex items-center gap-2 px-2 pt-2 font-semibold">
            <Mark />
            Buketz
          </div>
          <nav aria-label="Projekt" className="flex flex-col gap-0.5">
            <p className="text-muted px-2 text-xs">{WORKSPACE}</p>
            <p className="mb-2 px-2 text-sm font-semibold">{PROJECT}</p>
            {links(
              "flex items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-active",
              "bg-active font-medium",
            )}
          </nav>
          <section
            aria-label="Einstellungen des Prototyps"
            className="mt-auto flex flex-col gap-4"
          >
            <Settings />
            <div className="border-line border-t pt-3 text-sm">
              <Actor actor={me} />
            </div>
          </section>
        </aside>

        <div className="flex min-w-0 flex-col">
          <header className="bg-ground border-line sticky top-0 z-10 flex min-h-12 items-center gap-2 border-b px-4 pt-[env(safe-area-inset-top)] lg:hidden">
            <Mark />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">
              {PROJECT}
            </p>
            <Button
              look="quiet"
              icon="more"
              label="Menü"
              className="-mr-3"
              onClick={() => setMenuOpen(true)}
            />
          </header>
          <main className="flex min-w-0 flex-1 flex-col gap-4 p-4 pb-28 lg:p-6">
            {area === "aufgaben" && (
              <TaskArea
                view={view === "tabelle" || view === "board" ? view : "liste"}
                filter={filter}
                setFilter={setFilter}
              />
            )}
            {area === "dokumente" && <Documents />}
            {area === "felder" && <FieldEditor />}
          </main>
          <nav
            aria-label="Bereiche"
            className="bg-surface border-line fixed inset-x-0 bottom-0 z-10 flex border-t pb-[env(safe-area-inset-bottom)] lg:hidden"
          >
            {links(
              "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[min(0.75rem,5.5vw)]",
              "font-semibold",
            )}
          </nav>
        </div>
      </div>

      {task && <TaskPanel key={task.id} task={task} />}

      <div
        role="status"
        className="pointer-events-none fixed inset-x-4 bottom-20 z-30 flex justify-center lg:bottom-6"
      >
        {message && (
          <p className="bg-fg text-bg pointer-events-auto flex max-w-md items-center gap-2 rounded-lg py-1 pr-1 pl-4 text-sm shadow-lg">
            {message}
            <button
              type="button"
              aria-label="Hinweis schließen"
              onClick={() => setMessage("")}
              className="inline-flex shrink-0 items-center justify-center"
            >
              <Icon name="close" />
            </button>
          </p>
        )}
      </div>

      {menuOpen && (
        <Sheet title={WORKSPACE} onClose={() => setMenuOpen(false)}>
          <div className="text-sm">
            <Actor actor={me} />
          </div>
          <Settings />
        </Sheet>
      )}
    </div>
  );
}
