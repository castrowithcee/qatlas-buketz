"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { Rename } from "@/app/_ui/rename";
import { Sheet } from "@/app/_ui/sheet";
import { useArrange } from "./arrange";
import { arrangeAction } from "./arrange-actions";
import type { SectionPlace } from "./move-target";
import { useIsAdding } from "./new-task";

/** A section of the list under its heading, which can be folded away. */
export function SectionFold({
  name,
  groupKey,
  heading,
  menu,
  children,
}: {
  name: string;
  /** Of the group. A new task in it opens it. */
  groupKey: string;
  heading: ReactNode;
  menu?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const isAdding = useIsAdding(groupKey);
  if (isAdding && !open) setOpen(true);
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="group/section flex items-center">
        <button
          type="button"
          aria-label={`Aufgaben in „${name}“ anzeigen`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="text-muted hover:bg-hover rounded-control min-h-target min-w-target mx-[calc((1.125rem-var(--target))/2)] flex shrink-0 items-center justify-center"
        >
          <Icon
            name="chevron"
            className={`size-4 ${open ? "" : "-rotate-90"}`}
          />
        </button>
        <div className="min-w-0 flex-1 pl-1.5">{heading}</div>
        {menu && (
          <span className="flex shrink-0 opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100 has-aria-expanded:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">
            {menu}
          </span>
        )}
      </div>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export function SectionMenu({ id, name, version, up, down }: SectionPlace) {
  const { state, pending, send } = useArrange();
  const [open, setOpen] = useState<{
    sheet: "rename" | "remove";
    since: number;
    version: number;
  } | null>(null);
  const [entered, setEntered] = useState(name);
  const formId = useId();
  const answer =
    open && state && state.attempt > open.since && state.target === id
      ? state
      : null;
  const sheet = open && !answer?.ok ? open.sheet : null;
  const close = () => setOpen(null);
  return (
    <>
      <Menu
        label={`Abschnitt ${name} bearbeiten`}
        look="quiet"
        items={[
          { id: "rename", label: "Umbenennen", icon: "edit" },
          { id: "up", label: "Nach oben", icon: "up", disabled: up === null },
          {
            id: "down",
            label: "Nach unten",
            icon: "down",
            disabled: down === null,
          },
          {
            id: "remove",
            label: "Entfernen",
            icon: "trash",
            separated: true,
            danger: true,
          },
        ]}
        onSelect={(chosen) => {
          if (chosen === "up" || chosen === "down") {
            send({
              intent: "move-section",
              sectionId: id,
              version,
              after: (chosen === "up" ? up : down)!,
            });
            return;
          }
          setEntered(name);
          setOpen({
            sheet: chosen as "rename" | "remove",
            since: state?.attempt ?? 0,
            version,
          });
        }}
      />
      {sheet === "rename" && (
        <Sheet
          title="Abschnitt umbenennen"
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Abbrechen</Button>
              <Button
                type="submit"
                form={formId}
                look="primary"
                disabled={pending}
              >
                Speichern
              </Button>
            </>
          }
        >
          <form
            id={formId}
            onSubmit={(event) => {
              // Sent by hand: a form action would empty the field, also after a conflict.
              event.preventDefault();
              send({
                intent: "rename-section",
                sectionId: id,
                // The one the name rests on; after a refusal the current one is on the page.
                version: answer ? version : open!.version,
                name: entered,
              });
            }}
          >
            <Field
              label="Name"
              name="name"
              required
              autoComplete="off"
              value={entered}
              onChange={(event) => setEntered(event.target.value)}
              data-autofocus
            />
          </form>
          {answer && <Notice tone="error">{answer.message}</Notice>}
        </Sheet>
      )}
      {sheet === "remove" && (
        <Sheet
          title={`Abschnitt „${name}“ entfernen`}
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Abbrechen</Button>
              <Button
                look="danger"
                disabled={pending}
                onClick={() =>
                  send({ intent: "remove-section", sectionId: id, version })
                }
              >
                Abschnitt entfernen
              </Button>
            </>
          }
        >
          <p className="text-sm">
            Die Aufgaben des Abschnitts bleiben erhalten und stehen danach unter
            „Ohne Abschnitt“.
          </p>
          {answer && <Notice tone="error">{answer.message}</Notice>}
        </Sheet>
      )}
    </>
  );
}

/** Adds a section in one line, in the place where it will stand. */
export function NewSection() {
  const { projectId } = useArrange();
  const [isOpen, setIsOpen] = useState(false);
  const [added, setAdded] = useState("");
  async function save(name: string) {
    const form = new FormData();
    form.set("intent", "create-section");
    form.set("projectId", projectId);
    form.set("name", name);
    // Apart from the shared state, so that the answer to another change leaves the line alone.
    const answer = await arrangeAction(null, form);
    if (!answer?.ok) return answer?.message ?? "Speichern fehlgeschlagen.";
    setAdded(answer.message);
  }
  return (
    <div className="mt-2.5 flex flex-col gap-1">
      {isOpen && (
        <div className="max-w-sm">
          <Rename
            name=""
            label="Name des Abschnitts"
            save={save}
            onClose={() => setIsOpen(false)}
          />
        </div>
      )}
      <button
        type="button"
        onClick={() => {
          setAdded("");
          setIsOpen(true);
        }}
        className="text-faint hover:text-fg hover:bg-raise rounded-control min-h-target flex cursor-pointer items-center gap-2.5 px-2 text-sm"
      >
        <Icon name="plus" />
        Abschnitt
      </button>
      <p role="status" className="sr-only">
        {added}
      </p>
    </div>
  );
}
