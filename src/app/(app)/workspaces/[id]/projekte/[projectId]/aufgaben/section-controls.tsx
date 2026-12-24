"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import { useArrange } from "./arrange";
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

/** Adds a section by its name. Works without JavaScript too. */
export function NewSection() {
  const { state, action, pending, projectId } = useArrange();
  // Kept while other changes answer: the key below would fall back and drop a name being typed.
  const [answer, setAnswer] = useState<typeof state>(null);
  if (state?.intent === "create-section" && state !== answer) setAnswer(state);
  return (
    <details open={answer?.ok === false || undefined} className="mt-2.5">
      <summary className="text-faint hover:text-fg hover:bg-raise rounded-control min-h-target flex cursor-pointer items-center gap-2.5 px-2 text-sm">
        <Icon name="plus" />
        Neuer Abschnitt
      </summary>
      <form
        key={answer?.attempt ?? 0}
        action={action}
        className="flex max-w-sm flex-col items-start gap-2 p-2"
      >
        <input type="hidden" name="intent" value="create-section" />
        <input type="hidden" name="projectId" value={projectId} />
        <Field
          label="Name des Abschnitts"
          name="name"
          required
          autoComplete="off"
          defaultValue={answer?.name ?? ""}
        />
        <SubmitButton busy={pending}>Abschnitt anlegen</SubmitButton>
      </form>
      {answer && !answer.ok && <Notice tone="error">{answer.message}</Notice>}
    </details>
  );
}
