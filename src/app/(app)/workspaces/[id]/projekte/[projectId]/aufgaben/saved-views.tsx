"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  startTransition,
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { Rename } from "@/app/_ui/rename";
import { Sheet } from "@/app/_ui/sheet";
import {
  PRESENTATIONS,
  VIEW_NAME_MAX_LENGTH,
  type Presentation,
} from "@/lib/views/rules";
import { moveTarget, savedViewHref, type SavedViewItem } from "./saved-view";
import type { SavedViewAnswer, SavedViewRequest } from "./saved-view-actions";
import { PRESENTATION } from "./presentations";
import { FilterChips, ViewMenus, type Lanes } from "./view-menus";
import {
  defaultView,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

const NO_ANSWER: SavedViewAnswer = {
  ok: false,
  message:
    "Der Server hat nicht geantwortet. Deine Eingabe ist noch da. Prüfe die Verbindung und deine Anmeldung und sende sie erneut.",
};

const NEW_NAME = "Neue Ansicht";
const ALL_TASKS = "Alle Aufgaben";

/** The question before removing; it stays when the view behind it changes or goes. */
type Removal = { id: string; name: string; version: number };

/**
 * The one bar above the tasks: all tasks, then the saved views with what the account may do with
 * them, filter, sorting and display, and below the set filters with saving or discarding what
 * differs from the open view.
 */
export function SavedViews({
  path: home,
  act,
  source,
  options: loaded,
  lanes,
  items,
  unavailable,
  canShare,
  allTasks = true,
}: {
  /** Address of the page, without query. */
  path: string;
  /** The server action that changes the saved views of this page. */
  act: (request: SavedViewRequest) => Promise<SavedViewAnswer>;
  source: ViewSource;
  options: ViewOptions;
  lanes?: Lanes;
  items: SavedViewItem[];
  /** The address named a view that cannot be shown. */
  unavailable: boolean;
  canShare: boolean;
  /** Whether "Alle Aufgaben" stands first. Without it one of the items is always open. */
  allTasks?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [answer, setAnswer] = useState<SavedViewAnswer | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // Ahead of the server while the page loads, so that the next choice builds on the last one.
  const [options, setOptions] = useOptimistic(loaded);

  const view = items.find(({ id }) => id === options.view);
  const presentation = options.presentation ?? "list";
  const here = (changes: Partial<ViewOptions>) =>
    savedViewHref(home, { ...options, ...changes });
  const query = viewQuery({
    ...options,
    presentation: undefined,
    view: undefined,
  });
  const changed = view
    ? here({ view: view.id }) !== view.href
    : here({ view: undefined }) !== savedViewHref(home, defaultView(source));

  // Scrolls the bar alone; scrollIntoView would move the page as well.
  useEffect(() => {
    const box = list.current!;
    const link = box.querySelector<HTMLElement>("[aria-current]");
    if (!link) return;
    box.scrollLeft +=
      link.getBoundingClientRect().left -
      box.getBoundingClientRect().left -
      (box.clientWidth - link.offsetWidth) / 2;
  }, [view?.id]);

  function change(next: ViewOptions) {
    startTransition(() => {
      setOptions(next);
      router.replace(savedViewHref(home, next), {
        scroll: false,
      });
    });
  }

  function send(request: SavedViewRequest) {
    setAnswer(null);
    start(async () => {
      const result = await act(request).catch(() => NO_ANSWER);
      setAnswer(result);
      if (!result.ok) return;
      setRemoval(null);
      if (request.intent === "create" && result.viewId) {
        setRenaming(result.viewId);
        router.push(
          here({ presentation: request.presentation, view: result.viewId }),
          { scroll: false },
        );
      } else if (result.left && "viewId" in request) {
        if (request.viewId === view?.id) {
          router.replace(allTasks ? here({ view: undefined }) : home, {
            scroll: false,
          });
        } else router.refresh();
      }
    });
  }
  const create = (shown: Presentation) =>
    send({
      intent: "create",
      name: NEW_NAME,
      presentation: shown,
      query,
    });

  function onMenu(item: SavedViewItem, chosen: string) {
    const { id, name, version } = item;
    const target = { viewId: id, version };
    setAnswer(null);
    if (chosen === "rename") setRenaming(id);
    else if (chosen === "remove") setRemoval({ id, name, version });
    else if (chosen === "share" || chosen === "unshare") {
      send({ intent: chosen, ...target });
    } else {
      const ids = items.map((one) => one.id);
      const after = moveTarget(ids, id, chosen === "left" ? -1 : 1);
      if (after !== undefined) send({ intent: "move", after, ...target });
    }
  }

  async function rename(item: SavedViewItem, name: string) {
    const result = await act({
      intent: "rename",
      viewId: item.id,
      version: item.version,
      name,
    }).catch(() => NO_ANSWER);
    if (!result.ok) return result.message;
    setAnswer(result);
  }

  function menuItems(item: SavedViewItem, at: number): MenuItem[] {
    const sharing: MenuItem[] = item.shared
      ? [{ id: "unshare", label: "Teilen zurücknehmen", icon: "lock" }]
      : canShare
        ? [{ id: "share", label: "Für das Projekt teilen", icon: "users" }]
        : [];
    return [
      { id: "rename", label: "Umbenennen", icon: "edit" as const },
      ...sharing,
      {
        id: "left",
        label: "Nach links",
        icon: "back" as const,
        disabled: at === 0,
      },
      {
        id: "right",
        label: "Nach rechts",
        icon: "forward" as const,
        disabled: at === items.length - 1,
      },
      {
        id: "remove",
        label: "Löschen",
        icon: "trash" as const,
        separated: true,
        danger: true,
      },
    ].map((one) => ({ ...one, disabled: pending || one.disabled }));
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* With large text the menus get a line of their own instead of squeezing out the views. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <div className="flex min-w-0 grow basis-48 items-center gap-1">
          <nav aria-label="Ansichten" className="min-w-0">
            <ul
              ref={list}
              className="relative flex [scrollbar-width:none] items-center gap-0.5 overflow-x-auto"
            >
              {allTasks && (
                <li className={PILL}>
                  <Link
                    href={home}
                    scroll={false}
                    aria-current={view ? undefined : "page"}
                    className={LINK}
                  >
                    <Icon name={PRESENTATION.list.icon} />
                    {ALL_TASKS}
                    <span className="sr-only">(Liste)</span>
                  </Link>
                </li>
              )}
              {items.map((item, at) => (
                <li key={item.id} className={PILL}>
                  {renaming === item.id ? (
                    <span className="w-44">
                      <Rename
                        name={item.name}
                        label="Name der Ansicht"
                        maxLength={VIEW_NAME_MAX_LENGTH}
                        save={(name) => rename(item, name)}
                        onClose={() => setRenaming(null)}
                      />
                    </span>
                  ) : (
                    <Link
                      href={item.href}
                      scroll={false}
                      aria-current={item === view ? "page" : undefined}
                      title={item.name}
                      className={LINK}
                    >
                      <Icon
                        name={
                          PRESENTATION[
                            item === view ? presentation : item.presentation
                          ].icon
                        }
                      />
                      <span className="max-w-60 truncate">{item.name}</span>
                      <span className="sr-only">
                        (
                        {
                          PRESENTATION[
                            item === view ? presentation : item.presentation
                          ].name
                        }
                        {item.shared
                          ? ", geteilt im Projekt"
                          : ", nur für dich"}
                        )
                      </span>
                      {/* Without sharing all of them are personal. */}
                      {allTasks && !item.shared && (
                        <Icon name="lock" className="size-3" />
                      )}
                    </Link>
                  )}
                  {item.canChange && (
                    <span
                      className={
                        item === view
                          ? "flex"
                          : "flex w-0 overflow-hidden group-focus-within:w-auto group-hover:w-auto max-md:hidden pointer-coarse:hidden"
                      }
                    >
                      <Menu
                        label={`Ansicht „${item.name}“ bearbeiten`}
                        look="quiet"
                        items={menuItems(item, at)}
                        onSelect={(chosen) => onMenu(item, chosen)}
                      />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </nav>
          <Menu
            label="Neue Ansicht"
            icon="plus"
            look="quiet"
            items={PRESENTATIONS.map((id) => ({
              id,
              label: PRESENTATION[id].name,
              icon: PRESENTATION[id].icon,
              disabled: pending,
            }))}
            onSelect={(id) => create(id as Presentation)}
          />
        </div>
        <ViewMenus
          source={source}
          options={options}
          onChange={change}
          lanes={lanes}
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
      {(changed || Object.keys(options.filters).length > 0) && (
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5 md:flex-wrap">
          <FilterChips source={source} options={options} onChange={change} />
          {changed && (
            <div className="ml-auto flex shrink-0 gap-1 max-md:order-first max-md:ml-0">
              <p className="sr-only">
                Die Anzeige weicht von „{view?.name ?? ALL_TASKS}“ ab.
              </p>
              <Link
                href={view?.href ?? home}
                replace
                scroll={false}
                className={`${buttonClass("quiet")} text-sm`}
              >
                Verwerfen
              </Link>
              {view?.canChange ? (
                <Button
                  className="text-sm"
                  disabled={pending}
                  onClick={() =>
                    send({
                      intent: "save",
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
                <Button
                  className="text-sm"
                  disabled={pending}
                  onClick={() => create(presentation)}
                >
                  {view
                    ? "Als eigene Ansicht speichern"
                    : "Als neue Ansicht speichern"}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {!removal && answer && (
        <Notice tone={answer.ok ? "info" : "error"}>{answer.message}</Notice>
      )}

      {removal && (
        <Sheet
          title={`Ansicht „${removal.name}“ löschen`}
          onClose={() => setRemoval(null)}
          footer={
            <>
              <Button onClick={() => setRemoval(null)}>Abbrechen</Button>
              <Button
                look="danger"
                disabled={pending}
                onClick={() =>
                  send({
                    intent: "remove",
                    viewId: removal.id,
                    // After a refusal the current version is on the page.
                    version:
                      (answer &&
                        items.find(({ id }) => id === removal.id)?.version) ||
                      removal.version,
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
  "group has-[[aria-current]]:bg-active hover:bg-hover rounded-control flex shrink-0 items-center";
const LINK =
  "text-muted hover:text-fg aria-[current]:text-fg min-h-target min-w-target rounded-control flex items-center gap-2 px-2.5 text-sm whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:font-semibold";
