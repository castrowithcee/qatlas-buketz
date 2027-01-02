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
  type ReactNode,
} from "react";
import { VIEW_NAME_MAX_LENGTH } from "@/lib/views/rules";
import { Button, buttonClass } from "./button";
import { ConditionSheet } from "./condition-chips";
import { NO_CONDITIONS } from "./conditions";
import {
  DisplayContext,
  type ColumnActions,
  type FieldLinks,
} from "./display-context";
import {
  filterCount,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { Notice } from "./form";
import { Icon } from "./icons";
import { Menu, type MenuItem } from "./menu";
import { LoadingSpot } from "./page-loading/spot";
import { PRESENTATION, type AnyPresentation } from "./presentations";
import { Rename } from "./rename";
import {
  moveTarget,
  type SavedViewAnswer,
  type SavedViewItem,
  type SavedViewRequest,
} from "./saved-view";
import { Sheet } from "./sheet";
import { FilterChips, ViewMenus, type Lanes } from "./view-menus";

const NO_ANSWER: SavedViewAnswer = {
  ok: false,
  message:
    "Der Server hat nicht geantwortet. Deine Eingabe ist noch da. Prüfe die Verbindung und deine Anmeldung und sende sie erneut.",
};

const NEW_NAME = "Neue Ansicht";

/** The question before removing; it stays when the view behind it changes or goes. */
type Removal = { id: string; name: string; version: number };

/** A view that is always there and has no record. */
export type FixedView = {
  /** As the address names it; the first one goes without. */
  id?: string;
  name: string;
  href: string;
  presentation: AnyPresentation;
};

/** What the bar says about what the page lists. */
export type ViewWords = {
  share: string;
  shared: string;
  /** Before a view is deleted. */
  kept: string;
};

export type ViewBarProps<Options extends DisplayOptions> = {
  /** Address of the page, without query. */
  path: string;
  /** The server action that changes the saved views of this page. */
  act: (request: SavedViewRequest) => Promise<SavedViewAnswer>;
  options: Options;
  lanes?: Lanes;
  items: SavedViewItem[];
  /** The address named a view that cannot be shown. */
  unavailable: boolean;
  /** What of the address itself was left out, in words. */
  ignored?: string[];
  canShare: boolean;
  /** Where the fields behind the columns of a table can be edited. */
  fieldLinks?: FieldLinks;
  /** See Display. */
  columnActions?: ColumnActions;
  /** Before the views, such as what chooses between several tables. A phone then shows no more than fits in one line. */
  before?: ReactNode;
  /** Beside filter, sorting and display. */
  beside?: ReactNode;
  /**
   * Parameters of the address that say which part of the presentation is shown, such as a month.
   * They stay while the presentation does, and no view stores them.
   */
  carried?: string;
  /** The same for what concerns the page as a whole. They stay with every presentation and every view. */
  kept?: string;
  /** What the page lists. A table offers in its headings what the bar offers. */
  children?: ReactNode;
};

/**
 * The one bar above what a page lists: the fixed views, then the saved ones with what the account
 * may do with them, filter, sorting and display, and below the set filters with saving or
 * discarding what differs from the open view.
 */
export function ViewBar<Options extends DisplayOptions>({
  path: home,
  act,
  choices: offered,
  query: queryOf,
  options: loaded,
  lanes,
  items,
  unavailable,
  ignored = [],
  canShare,
  fieldLinks,
  columnActions,
  before,
  beside,
  carried = "",
  kept = "",
  children,
  fixed,
  words,
}: ViewBarProps<Options> & {
  /** Also as they are with these options. */
  choices: DisplayChoices | ((options: Options) => DisplayChoices);
  /** The query of the address for these options, with "?" or empty. */
  query: (options: Options) => string;
  /** Without one, one of the items is always open and none can be shared. */
  fixed: FixedView[];
  words: ViewWords;
}) {
  const hrefOf = (options: Options) => home + queryOf(options);
  const hasFixed = fixed.length > 0;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [answer, setAnswer] = useState<SavedViewAnswer | null>(null);
  const [nesting, setNesting] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const changing = useRef(false);
  // Ahead of the server while the page loads, so that the next choice builds on the last one.
  const [options, setOptions] = useOptimistic(loaded);
  const choices = typeof offered === "function" ? offered(options) : offered;

  const view = items.find(({ id }) => id === options.view);
  const leftOut = [...new Set([...(view?.ignored ?? []), ...ignored])];
  const open =
    view ??
    fixed.find(({ id }) => id === options.view) ??
    fixed[0] ??
    items[0]!;
  const presentation = options.presentation ?? choices.presentations[0]!;
  const here = (changes: Partial<DisplayOptions>) =>
    hrefOf({ ...options, ...changes });
  const query = queryOf({
    ...options,
    presentation: undefined,
    view: undefined,
  });
  const changed = here({ view: open.id }) !== open.href;
  /** The columns of a board stand for a field, where the page lists what has fields of its own. */
  const hasFieldLanes = choices.conditions !== undefined;
  const join = (href: string, more: string) =>
    more ? `${href}${href.includes("?") ? "&" : "?"}${more}` : href;
  const keep = (href: string) => join(href, kept);
  const carry = (href: string, shown: AnyPresentation | undefined) =>
    join(keep(href), shown === presentation ? carried : "");

  // Scrolls the bar alone; scrollIntoView would move the page as well.
  useEffect(() => {
    const box = list.current!;
    const link = box.querySelector<HTMLElement>("[aria-current]");
    if (!link) return;
    box.scrollLeft +=
      link.getBoundingClientRect().left -
      box.getBoundingClientRect().left -
      (box.clientWidth - link.offsetWidth) / 2;
  }, [open.id]);

  // A condition that was removed took the focus with it.
  useEffect(() => {
    if (!changing.current) return;
    changing.current = false;
    if (document.activeElement !== document.body) return;
    root.current!.querySelector<HTMLElement>("[data-filters] button")?.focus();
  });

  function change(next: Options) {
    changing.current = choices.conditions !== undefined;
    startTransition(() => {
      setOptions(next);
      router.replace(carry(hrefOf(next), next.presentation), {
        scroll: false,
      });
    });
  }

  function send(request: SavedViewRequest) {
    setAnswer(null);
    start(async () => {
      const result = await act(request).catch(() => NO_ANSWER);
      // Together with the refreshed views. Ahead of them the buttons would still move after it.
      startTransition(() => setAnswer(result));
      if (!result.ok) return;
      setRemoval(null);
      if (request.intent === "create" && result.viewId) {
        setRenaming(result.viewId);
        router.push(
          carry(
            here({ presentation: request.presentation, view: result.viewId }),
            request.presentation,
          ),
          { scroll: false },
        );
      } else if (result.left && "viewId" in request) {
        if (request.viewId === view?.id) {
          router.replace(keep(hasFixed ? here({ view: undefined }) : home), {
            scroll: false,
          });
        } else router.refresh();
      }
    });
  }
  // Such a board cannot be kept. Shown it says itself what it lacks.
  const lacksLanes = (shown: AnyPresentation) =>
    shown === "board" && hasFieldLanes && choices.lanes.length === 0;
  const create = (shown: AnyPresentation, content = query) =>
    lacksLanes(shown)
      ? change({ ...options, presentation: shown })
      : send({
          intent: "create",
          name: NEW_NAME,
          presentation: shown,
          query: content,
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
        ? [{ id: "share", label: words.share, icon: "users" }]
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

  const add = (
    <Menu
      label="Neue Ansicht"
      icon="plus"
      look="quiet"
      items={choices.presentations.map((id) => ({
        id,
        label: PRESENTATION[id].name,
        icon: PRESENTATION[id].icon,
        disabled: pending,
      }))}
      onSelect={(id) =>
        create(
          id as AnyPresentation,
          changed || !choices.newGroup
            ? query
            : queryOf({
                ...options,
                presentation: undefined,
                view: undefined,
                group: choices.newGroup,
              }),
        )
      }
    />
  );
  const bar = (
    <div ref={root} className="flex min-w-0 flex-col gap-2">
      {/* With large text the menus get a line of their own instead of squeezing out the views. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {before}
        <div
          className={`flex min-w-0 grow items-center gap-1 ${before ? "basis-28 md:basis-48" : "basis-48"}`}
        >
          <nav aria-label="Ansichten" className="min-w-0">
            <ul
              ref={list}
              className="relative flex [scrollbar-width:none] items-center gap-0.5 overflow-x-auto"
            >
              {fixed.map((one) => (
                <li key={one.name} className={PILL}>
                  <Link
                    href={keep(one.href)}
                    scroll={false}
                    aria-current={one === open ? "page" : undefined}
                    className={LINK}
                  >
                    <Icon name={PRESENTATION[one.presentation].icon} />
                    {one.name}
                    <span className="sr-only">
                      ({PRESENTATION[one.presentation].name})
                    </span>
                  </Link>
                </li>
              ))}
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
                      prefetch={false}
                      href={keep(item.href)}
                      scroll={false}
                      aria-current={item === view ? "page" : undefined}
                      data-tip={item.name}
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
                        {item.shared ? `, ${words.shared}` : ", nur für dich"})
                      </span>
                      {/* Without sharing all of them are personal. */}
                      {hasFixed && !item.shared && (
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
              {before && <li className="shrink-0">{add}</li>}
            </ul>
          </nav>
          {!before && add}
        </div>
        {beside}
        <ViewMenus
          onNest={() => setNesting(true)}
          choices={choices}
          options={options}
          onChange={change}
          lanes={lanes}
          fieldLinks={fieldLinks}
          columnActions={columnActions}
        />
      </div>

      {unavailable && (
        <Notice>
          Diese Ansicht ist nicht verfügbar. Du siehst die normale Anzeige.
        </Notice>
      )}
      {leftOut.length > 0 && (
        <Notice>
          Beim Öffnen übergangen, weil nicht mehr verfügbar:{" "}
          {leftOut.join(", ")}.
        </Notice>
      )}
      {(changed || filterCount(choices, options) > 0) && (
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5 md:flex-wrap">
          <FilterChips
            choices={choices}
            options={options}
            onChange={change}
            onNest={() => setNesting(true)}
          />
          {changed && (
            <div className="ml-auto flex shrink-0 gap-1 max-md:order-first max-md:ml-0">
              <p className="sr-only">
                Die Anzeige weicht von „{open.name}“ ab.
              </p>
              <Link
                href={carry(open.href, open.presentation)}
                replace
                scroll={false}
                className={`${buttonClass("quiet")} text-sm`}
              >
                Verwerfen
              </Link>
              {lacksLanes(presentation) ? null : view?.canChange ? (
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

      {nesting && choices.conditions && (
        <ConditionSheet
          fields={choices.conditions}
          filter={options.conditions ?? NO_CONDITIONS}
          onFilter={(conditions) => change({ ...options, conditions })}
          onClose={() => setNesting(false)}
        />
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
            {words.kept} Eine gelöschte Ansicht lässt sich nicht
            wiederherstellen.
          </p>
          {answer && !answer.ok && (
            <Notice tone="error">{answer.message}</Notice>
          )}
        </Sheet>
      )}
    </div>
  );
  const first = fixed[0] ?? items[0]!;
  // What the page has, not what was just chosen and still loads.
  const shown = [...items, ...fixed].find(({ id }) => id === loaded.view);
  return (
    <>
      {bar}
      <LoadingSpot
        level="part"
        path={home}
        views={{
          shown: {
            view: (shown ?? first).id,
            presentation: loaded.presentation ?? first.presentation,
          },
          first: { view: first.id, presentation: first.presentation },
          known: [...fixed, ...items].map(({ id }) => id),
        }}
      />
      <DisplayContext
        value={{
          choices,
          options,
          // Everything that offers a choice spreads the options it was given.
          onChange: (next) => change(next as Options),
          fieldLinks,
          columnActions,
        }}
      >
        {children}
      </DisplayContext>
    </>
  );
}

const PILL =
  "group has-[[aria-current]]:bg-active hover:bg-hover rounded-control flex shrink-0 items-center";
const LINK =
  "text-muted hover:text-fg aria-[current]:text-fg min-h-target min-w-target rounded-control flex items-center gap-2 px-2.5 text-sm whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:font-semibold";
