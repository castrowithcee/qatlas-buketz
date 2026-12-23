"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import type { SavedView } from "@/lib/views";
import { moveTarget, savedViewHref, type SavedViewItem } from "./saved-view";
import {
  savedViewAction,
  type SavedViewAnswer,
  type SavedViewRequest,
} from "./saved-view-actions";
import { DEFAULT_VIEW, viewQuery, type ViewOptions } from "./view-options";

const NO_ANSWER: SavedViewAnswer = {
  ok: false,
  message:
    "Der Server hat nicht geantwortet. Deine Eingabe ist noch da. Prüfe die Verbindung und deine Anmeldung und sende sie erneut.",
};

/** An open sheet: it keeps what was entered even when the view behind it changes or goes. */
type Open =
  | { sheet: "create"; name: string }
  | { sheet: "rename" | "remove"; id: string; name: string; version: number };

/**
 * The saved views above the tasks: opening one, saving what is shown, and what the account may do
 * with the open one.
 */
export function SavedViews({
  workspaceId,
  projectId,
  presentation,
  options,
  items,
  unavailable,
  canShare,
}: {
  workspaceId: string;
  projectId: string;
  presentation: SavedView["presentation"];
  options: ViewOptions;
  items: SavedViewItem[];
  /** The address named a view that cannot be shown. */
  unavailable: boolean;
  canShare: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<Open | null>(null);
  const [answer, setAnswer] = useState<SavedViewAnswer | null>(null);
  const formId = useId();

  const view = items.find(({ id }) => id === options.view);
  const here = (view: string | undefined) =>
    savedViewHref(workspaceId, projectId, presentation, { ...options, view });
  const changed = view !== undefined && here(view.id) !== view.href;
  const plain = savedViewHref(workspaceId, projectId, presentation, {
    ...options,
    view: undefined,
  });
  const query = viewQuery({ ...options, view: undefined });

  function send(request: SavedViewRequest) {
    setAnswer(null);
    start(async () => {
      const result = await savedViewAction(request).catch(() => NO_ANSWER);
      setAnswer(result);
      if (!result.ok) return;
      setOpen(null);
      if (result.viewId) router.push(here(result.viewId), { scroll: false });
      else if (result.left) router.replace(plain, { scroll: false });
    });
  }
  const show = (next: Open) => {
    setAnswer(null);
    setOpen(next);
  };
  const saveAs = () => show({ sheet: "create", name: view?.name ?? "" });

  function onMenu(chosen: string) {
    const { id, name, version } = view!;
    const target = { projectId, viewId: id, version };
    if (chosen === "rename" || chosen === "remove") {
      show({ sheet: chosen, id, name, version });
    } else if (chosen === "share" || chosen === "unshare") {
      send({ intent: chosen, ...target });
    } else {
      const ids = items.map((item) => item.id);
      const after = moveTarget(ids, id, chosen === "left" ? -1 : 1);
      if (after !== undefined) send({ intent: "move", after, ...target });
    }
  }

  function submit(event: FormEvent) {
    // Sent by hand: the entered name stays, also after a refusal.
    event.preventDefault();
    if (open?.sheet === "create") {
      send({
        intent: "create",
        projectId,
        name: open.name,
        presentation,
        query,
      });
    } else if (open) {
      send({
        intent: "rename",
        projectId,
        viewId: open.id,
        // After a refusal the current version is on the page.
        version: versionOf(open),
        name: open.name,
      });
    }
  }
  const versionOf = (sheet: { id: string; version: number }) =>
    (answer && items.find(({ id }) => id === sheet.id)?.version) ||
    sheet.version;

  const at = items.findIndex(({ id }) => id === view?.id);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <nav
          aria-label="Gespeicherte Ansichten"
          className="min-w-0 flex-1 basis-48"
        >
          <ul className="flex flex-wrap gap-1">
            <li className="max-w-full">
              <Link
                href={savedViewHref(
                  workspaceId,
                  projectId,
                  presentation,
                  DEFAULT_VIEW,
                )}
                scroll={false}
                aria-current={view ? undefined : "true"}
                className={PILL}
              >
                Standard
              </Link>
            </li>
            {items.map((item) => (
              <li key={item.id} className="max-w-full">
                <Link
                  href={item.href}
                  scroll={false}
                  aria-current={item === view ? "true" : undefined}
                  title={item.shared ? "Geteilt im Projekt" : "Nur für dich"}
                  className={PILL}
                >
                  <Icon name={item.shared ? "users" : "lock"} />
                  <span className="min-w-0 break-words">{item.name}</span>
                  <span className="sr-only">
                    {item.shared ? "(geteilt im Projekt)" : "(nur für dich)"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {view?.canChange && (
          <Menu
            label={`Ansicht „${view.name}“ bearbeiten`}
            look="quiet"
            items={[
              {
                id: "rename",
                label: "Umbenennen",
                icon: "edit",
                disabled: pending,
              },
              {
                id: "left",
                label: "Nach links",
                icon: "back",
                disabled: pending || at === 0,
              },
              {
                id: "right",
                label: "Nach rechts",
                icon: "forward",
                disabled: pending || at === items.length - 1,
              },
              ...(view.shared
                ? [
                    {
                      id: "unshare",
                      label: "Teilen zurücknehmen",
                      icon: "lock" as const,
                      disabled: pending,
                    },
                  ]
                : canShare
                  ? [
                      {
                        id: "share",
                        label: "Für das Projekt teilen",
                        icon: "users" as const,
                        disabled: pending,
                      },
                    ]
                  : []),
              {
                id: "remove",
                label: "Löschen",
                icon: "trash",
                separated: true,
                danger: true,
                disabled: pending,
              },
            ]}
            onSelect={onMenu}
          />
        )}
        <Button
          look="quiet"
          icon="plus"
          label="Anzeige als Ansicht speichern"
          onClick={saveAs}
        />
      </div>

      {unavailable && (
        <Notice>
          Diese Ansicht ist nicht verfügbar. Du siehst die normale Anzeige.
        </Notice>
      )}
      {view && view.ignored.length > 0 && (
        <Notice>
          Beim Öffnen übergangen, weil nicht mehr verfügbar:{" "}
          {view.ignored.join(", ")}.
        </Notice>
      )}
      {changed && (
        <div className="bg-active rounded-box flex flex-wrap items-center gap-2 p-2">
          <p className="min-w-0 flex-1 basis-40 text-sm break-words">
            Die Anzeige weicht von „{view.name}“ ab.
          </p>
          <Link
            href={view.href}
            scroll={false}
            className={buttonClass("quiet")}
          >
            Verwerfen
          </Link>
          {view.canChange ? (
            <Button
              look="primary"
              disabled={pending}
              onClick={() =>
                send({
                  intent: "save",
                  projectId,
                  viewId: view.id,
                  version: view.version,
                  presentation,
                  query,
                })
              }
            >
              Speichern
            </Button>
          ) : (
            <Button look="primary" onClick={saveAs}>
              Als eigene Ansicht speichern
            </Button>
          )}
        </div>
      )}
      {!open && answer && (
        <Notice tone={answer.ok ? "info" : "error"}>{answer.message}</Notice>
      )}

      {open && open.sheet !== "remove" && (
        <Sheet
          title={
            open.sheet === "create" ? "Ansicht speichern" : "Ansicht umbenennen"
          }
          onClose={() => setOpen(null)}
          footer={
            <>
              <Button onClick={() => setOpen(null)}>Abbrechen</Button>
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
          <form id={formId} onSubmit={submit}>
            <Field
              label="Name"
              name="name"
              required
              maxLength={100}
              autoComplete="off"
              value={open.name}
              onChange={(event) =>
                setOpen({ ...open, name: event.target.value })
              }
              data-autofocus
            />
          </form>
          {open.sheet === "create" && (
            <p className="text-muted text-sm">
              Gespeichert werden Darstellung, Filter, Sortierung, Gruppierung
              und Spalten. Die neue Ansicht siehst nur du.
            </p>
          )}
          {answer && !answer.ok && (
            <Notice tone="error">{answer.message}</Notice>
          )}
        </Sheet>
      )}
      {open?.sheet === "remove" && (
        <Sheet
          title={`Ansicht „${open.name}“ löschen`}
          onClose={() => setOpen(null)}
          footer={
            <>
              <Button onClick={() => setOpen(null)}>Abbrechen</Button>
              <Button
                look="danger"
                disabled={pending}
                onClick={() =>
                  send({
                    intent: "remove",
                    projectId,
                    viewId: open.id,
                    version: versionOf(open),
                  })
                }
              >
                Ansicht löschen
              </Button>
            </>
          }
        >
          <p className="text-sm">
            Die Aufgaben bleiben erhalten. Eine gelöschte Ansicht lässt sich
            nicht wiederherstellen.
          </p>
          {answer && !answer.ok && (
            <Notice tone="error">{answer.message}</Notice>
          )}
        </Sheet>
      )}
    </div>
  );
}

const PILL =
  "hover:bg-active aria-[current]:bg-active aria-[current]:border-accent min-h-target min-w-target rounded-control flex items-center justify-center gap-2 border-2 border-transparent px-3 text-sm aria-[current]:font-semibold";
