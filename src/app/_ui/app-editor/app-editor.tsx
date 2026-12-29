"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";
import { flushSync } from "react-dom";
import type { AppEditor as Opened } from "@/lib/apps";
import {
  recentColors,
  type AppBlock,
  type AppDocument,
  type AppPage,
  type Rect,
} from "@/lib/apps/format";
import {
  baseAppDraftPath,
  baseAppEditorPath,
  baseAppPath,
  baseAppsPath,
} from "@/lib/auth/routes";
import { createBlockId } from "@/lib/pages/format/ids";
import { Button, buttonClass } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { CONTENT_ID } from "../content-id";
import { EmptyState } from "../empty-state";
import { Icon } from "../icons";
import { AppAccessSheet } from "../apps/access-sheet";
import { AccessLost, ConnectionBanner } from "../live-place";
import { loadAppEditorAction, saveAppDraftAction } from "./actions";
import { BlockList } from "./block-list";
import { BlockSettings } from "./block-settings";
import { contentsOf } from "./contents";
import { addBlock, changePage, placeBlock, removeBlock } from "./document";
import { createBlockDrag } from "./drag-block";
import { DraftMessages, problemsAt } from "./draft-messages";
import { SaveMark } from "../save-state";
import {
  DEVICES,
  EditorHead,
  publicationText,
  type Device,
} from "./editor-head";
import { EditorGrid, frameIn, placeText } from "./editor-grid";
import { EditorPage } from "./editor-page";
import { blockName, type BlockKind } from "./kinds";
import { dropDraft, leftDraft, showDraft } from "./open-drafts";
import { PageList } from "./page-list";
import { PageSettings } from "./page-settings";
import { addPage, movePage, ownFields, removePage } from "./pages";
import { PublishSheet } from "./publish-sheet";
import { createDraftSession } from "./session";
import {
  changeSignIn,
  SIGN_IN_ID,
  SignInEntry,
  SignInPreview,
  SignInSettings,
} from "./sign-in-page";
import { useLiveDraft } from "./use-live-draft";
import { VersionsSheet } from "./versions-sheet";

const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * The page in the address, null for the first one. Another one is shown without the server, which would have nothing
 * to say of a page that is not saved yet.
 */
function usePageAddress(workspaceId: string, appId: string) {
  const start = baseAppEditorPath(workspaceId, appId);
  const path = usePathname();
  const pageIn = (address: string) =>
    address.startsWith(`${start}/`) ? address.slice(start.length + 1) : null;
  const [pageId, setPageId] = useState(() => pageIn(path));
  useEffect(() => {
    const follow = () => {
      const { pathname } = window.location;
      if (!pathname.startsWith(start)) return;
      setPageId(
        pathname.startsWith(`${start}/`)
          ? pathname.slice(start.length + 1)
          : null,
      );
    };
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [path, start]);
  /** replace: the former one is gone, so that "back" must not lead there. */
  function openPage(id: string | null, replace = false) {
    if (id === pageId) return;
    window.history[replace ? "replaceState" : "pushState"](
      null,
      "",
      baseAppEditorPath(workspaceId, appId, id ?? undefined),
    );
    setPageId(id);
  }
  return [pageId, openPage] as const;
}

/** The side that a narrow window shows beside the page. A wide one has room for both. */
type Side = "blocks" | "settings" | null;

export function AppEditor({
  workspaceId,
  appId,
  accountId,
  opened,
}: {
  workspaceId: string;
  appId: string;
  accountId: string;
  /** As the server had it when the page was loaded. */
  opened: Opened;
}) {
  const { baseId } = opened.options;
  const [session] = useState(
    () =>
      leftDraft(accountId, appId) ??
      createDraftSession(accountId, opened, {
        save: (sent) =>
          saveAppDraftAction({ workspaceId, baseId, appId, ...sent }),
        load: () => loadAppEditorAction({ workspaceId, appId }),
      }),
  );
  useEffect(() => {
    // One that was left before is older than what the page came with.
    session.receive(opened);
    return showDraft(accountId, { baseId, appId }, session);
  }, [session, opened, accountId, baseId, appId]);
  const state = useSyncExternalStore(
    session.subscribe,
    session.getState,
    session.getState,
  );
  const connection = useLiveDraft(session, { workspaceId, baseId, appId });

  const { history, draft, options, app, isArchived: isReadOnly } = state;
  const { pages } = history.document;
  const [pageId, openPage] = usePageAddress(workspaceId, appId);
  const isSignIn = pageId === SIGN_IN_ID;
  const page =
    pageId === null ? pages[0] : pages.find(({ id }) => id === pageId);
  const contents = useMemo(
    () => (page ? contentsOf(page, draft, options) : new Map()),
    [page, draft, options],
  );

  const stored = draft.document.pages.find(({ id }) => id === page?.id);
  const storedTable = stored?.kind === "list" ? stored.tableId : undefined;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = page?.blocks.find(({ id }) => id === selectedId);
  const [side, setSide] = useState<Side>("blocks");
  const [device, setDevice] = useState<Device>("desktop");
  const [sheet, setSheet] = useState<"access" | "publish" | "versions" | null>(
    null,
  );
  /** What was just done that nothing else shows, until something is changed. */
  const [doneThen, setDoneThen] = useState<{
    text: string;
    after: AppDocument;
  } | null>(null);
  const done = doneThen?.after === history.document ? doneThen.text : null;
  const setDone = (text: string | null) =>
    setDoneThen(
      text === null
        ? null
        : { text, after: session.getState().history.document },
    );
  const [said, setSaid] = useState("");
  /** The page that was just deleted, offered back as long as nothing else has changed. */
  const [removed, setRemoved] = useState<{
    name: string;
    after: AppDocument;
  } | null>(null);
  const [drag] = useState(createBlockDrag);
  const area = useRef<HTMLElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLDivElement>(null);
  const settings = useRef<HTMLElement>(null);
  const focusNextRef = useRef<string | null>(null);

  const edit = (
    change: (document: AppDocument) => AppDocument,
    gesture?: string,
  ) => {
    session.edit({ type: "edit", change, ...(gesture && { gesture }) });
    return session.getState().history.document;
  };
  /** As the document has it by now. */
  const blockIn = (document: AppDocument, id: string) =>
    document.pages.flatMap(({ blocks }) => blocks).find((b) => b.id === id);
  const nameOf = (id: string) => contents.get(id)?.name ?? "Baustein";

  function add(kind: BlockKind, place?: Rect) {
    if (!page) return;
    const binding = kind.create(page, options);
    if (typeof binding === "string") return;
    const id = createBlockId();
    const block = { id, x: 0, y: 0, ...kind.size, ...binding } as AppBlock;
    const added = blockIn(
      edit((document) => addBlock(document, page.id, block, place)),
      id,
    );
    if (!added) {
      return setSaid("Auf dieser Seite ist kein Platz mehr für den Baustein.");
    }
    focusNextRef.current = id;
    setSelectedId(id);
    setSaid(`${blockName(added, options)} eingefügt: ${placeText(added)}.`);
  }
  function put(blockId: string, place: Rect, gesture?: string) {
    if (!page) return;
    const before = blockIn(session.getState().history.document, blockId);
    const after = edit(
      (document) => placeBlock(document, page.id, blockId, place),
      gesture,
    );
    setSelectedId(blockId);
    const block = blockIn(after, blockId);
    if (!block) return;
    const where = `${nameOf(blockId)}: ${placeText(block)}.`;
    const isThere = before && placeText(before) === placeText(block);
    setSaid(isThere ? `${where} Weiter geht es nicht.` : where);
  }
  function remove(blockId: string) {
    if (!page) return;
    edit((document) => removeBlock(document, page.id, blockId));
    setSelectedId(null);
    setSaid(`${nameOf(blockId)} entfernt.`);
  }
  function change(
    change: (block: AppBlock) => AppBlock,
    blockId: string,
    gesture?: string,
  ) {
    if (!page) return;
    edit(
      (document) =>
        changePage(document, page.id, (page) => ({
          ...page,
          blocks: page.blocks.map((one) =>
            one.id === blockId ? change(one) : one,
          ),
        })),
      gesture,
    );
  }
  function select(blockId: string | null, goesOn: boolean) {
    if (!goesOn) return setSelectedId(blockId);
    // At once and not later, when the focus may be somewhere else already. It is only shown with this.
    flushSync(() => {
      setSelectedId(blockId);
      setSide("settings");
    });
    settings.current?.focus();
  }

  function pickUp(event: PointerEvent, blockId: string, how: "move" | "size") {
    const block = page?.blocks.find(({ id }) => id === blockId);
    if (!page || !block) return;
    drag.start(event.nativeEvent, how, {
      ...{ block, blocks: page.blocks },
      ...{ grid: grid.current!, area: area.current! },
      onDrop(landed) {
        focusNextRef.current = blockId;
        put(blockId, landed);
      },
    });
  }
  function pickNew(event: PointerEvent, kind: BlockKind) {
    // There a click alone adds it.
    if (device === "phone") return;
    const binding = page && kind.create(page, options);
    if (!page || !binding || typeof binding === "string") return;
    if (!grid.current) return;
    chip.current!.textContent = kind.label;
    const id = createBlockId();
    drag.start(event.nativeEvent, "new", {
      block: { id, x: 0, y: 0, ...kind.size, ...binding } as AppBlock,
      blocks: page.blocks,
      ...{ grid: grid.current, area: area.current!, chip: chip.current },
      onDrop: (landed) => add(kind, landed),
    });
  }

  function step(type: "undo" | "redo") {
    const before = session.getState().history;
    session.edit({ type });
    const after = session.getState().history;
    if (after === before) return;
    setSaid(type === "undo" ? "Rückgängig gemacht." : "Wiederholt.");
    const { pages } = after.document;
    if (
      pageId !== null &&
      !isSignIn &&
      !pages.some(({ id }) => id === pageId)
    ) {
      openPage(pages[0]?.id ?? null, true);
    }
  }
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.defaultPrevented || sheet !== null) return;
      // There it takes back what was typed.
      if (event.target instanceof Element && event.target.closest(TYPING)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key !== "z" && (key !== "y" || event.shiftKey)) return;
      event.preventDefault();
      step(key === "z" && !event.shiftKey ? "undo" : "redo");
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function showPage(id: string) {
    setSelectedId(null);
    openPage(id);
  }
  function createPage(created: AppPage) {
    edit((document) => addPage(document, created));
    showPage(created.id);
    setSaid(`Seite „${created.name}“ angelegt.`);
    // Its entries are read from what is stored.
    session.save();
    // A template can come with views that the editor does not know yet.
    if (created.blocks.some(({ type }) => type === "view")) session.load();
  }
  function shift(id: string, to: number) {
    const after = edit((document) => movePage(document, id, to));
    const at = after.pages.findIndex((one) => one.id === id);
    setSaid(`${after.pages[at]?.name}: Stelle ${at + 1}.`);
    requestAnimationFrame(() =>
      window.document
        .querySelector<HTMLElement>(`[data-page-menu="${id}"] button`)
        ?.focus(),
    );
  }
  function renamePage(id: string) {
    showPage(id);
    setSide("settings");
    requestAnimationFrame(() =>
      settings.current
        ?.querySelector<HTMLInputElement>("[data-page-name]")
        ?.focus(),
    );
  }
  function deletePage(id: string) {
    const at = pages.findIndex((one) => one.id === id);
    const after = edit((document) => removePage(document, id));
    setRemoved({ name: pages[at]!.name, after });
    setSelectedId(null);
    if (page?.id === id) {
      const next = after.pages[at] ?? after.pages.at(-1);
      openPage(next?.id ?? null, true);
    }
    setSaid(`Seite „${pages[at]!.name}“ gelöscht.`);
    area.current?.focus();
  }
  function changeThePage(change: (page: AppPage) => AppPage, gesture?: string) {
    if (page)
      edit((document) => changePage(document, page.id, change), gesture);
  }

  const router = useRouter();
  const leaveTo = baseAppsPath(workspaceId, baseId);
  const [asksToLeave, setAsksToLeave] = useState(false);
  async function leave() {
    if (await session.settle()) router.push(leaveTo);
    else setAsksToLeave(true);
  }
  async function view() {
    if (await session.settle()) {
      router.push(
        baseAppDraftPath(
          workspaceId,
          appId,
          page && stored ? page.id : undefined,
        ),
      );
    } else {
      setDone(
        "Der Entwurf ist noch nicht gespeichert, deshalb zeigt „Ansehen“ ihn noch nicht.",
      );
    }
  }
  const blockedReason = isReadOnly
    ? "In einer archivierten Base lässt sich nichts veröffentlichen."
    : app.publication === "unchanged" && state.isSaved
      ? "Seit der letzten Veröffentlichung hat sich nichts geändert."
      : null;
  function publish() {
    setDone(blockedReason);
    if (!blockedReason) setSheet("publish");
  }
  /** Their buttons go away with what they do. */
  const thenToPage = (work: () => void) => () => {
    work();
    area.current?.focus();
  };

  if (state.isGone || connection === "lost") return <AccessLost texts={[]} />;
  const { past, future } = history;
  const panel =
    "border-line bg-bg w-52 shrink-0 flex-col gap-5 overflow-y-auto overscroll-contain px-3.5 py-4 lg:flex xl:w-60";
  const previewClass = `mx-auto flex flex-col gap-4 ${DEVICES.find((one) => one.id === device)!.width}`;
  const signInBackground = history.document.signIn?.background;
  const signInFileId =
    signInBackground?.kind === "file" ? signInBackground.fileId : null;
  const toggle = (one: "blocks" | "settings", label: string) => (
    <Button
      look="quiet"
      icon={one === "blocks" ? "panelLeft" : "panelRight"}
      label={label}
      aria-expanded={side === one}
      aria-controls={`app-editor-side-${one}`}
      onClick={() => setSide(side === one ? null : one)}
      className="lg:hidden"
    />
  );
  return (
    <>
      <div className="flex min-h-dvh flex-col items-start gap-6 p-4 pt-[calc(env(safe-area-inset-top)+1rem)] min-[700px]:hidden">
        <Link href={leaveTo} prefetch={false} className={buttonClass("quiet")}>
          <Icon name="back" />
          Alle Apps
        </Link>
        <h1 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
          {app.name}
        </h1>
        <EmptyState
          title="Apps baust du am Rechner oder Tablet"
          action={
            app.isPublished && (
              <Link
                href={baseAppPath(workspaceId, appId)}
                className={buttonClass("primary")}
              >
                App öffnen
              </Link>
            )
          }
        >
          {`Zum Anordnen braucht der Editor mehr Platz.${app.isPublished ? " Nutzen kannst du die App auch hier." : ""}`}
        </EmptyState>
      </div>

      <div className="hidden h-dvh flex-col min-[700px]:flex">
        <EditorHead
          app={app}
          leave={{
            href: leaveTo,
            onNavigate(event) {
              if (session.getState().isSaved) return;
              event.preventDefault();
              void leave();
            },
          }}
          canUndo={past.length > 0 && !isReadOnly}
          canRedo={future.length > 0 && !isReadOnly}
          onStep={step}
          device={device}
          onDevice={setDevice}
          publication={publicationText(app.publication, state.isSaved)}
          saveStatus={
            isReadOnly && state.isSaved ? (
              <span className="text-muted">Nur Ansicht</span>
            ) : (
              <SaveMark
                state={
                  state.isSaved
                    ? "confirmed"
                    : state.problem || state.conflict
                      ? "failed"
                      : "saving"
                }
              />
            )
          }
          blockedReason={blockedReason}
          onPublish={publish}
          onView={() => void view()}
          onAccess={() => setSheet("access")}
          onVersions={() => setSheet("versions")}
          toggles={
            <>
              {toggle("blocks", "Seiten und Bausteine")}
              {toggle("settings", "Einstellungen")}
            </>
          }
        />
        <DraftMessages
          state={state}
          onRetry={session.save}
          onTake={thenToPage(session.takeTheirs)}
          onKeep={thenToPage(session.keepMine)}
          onDismiss={thenToPage(session.dismissNews)}
        />
        {done && (
          <div className="border-line bg-bg flex items-center gap-2 border-b px-4 py-1">
            <p className="min-w-0 flex-1 text-sm wrap-anywhere">{done}</p>
            <Button
              look="quiet"
              icon="close"
              label="Meldung schließen"
              onClick={() => {
                setDone(null);
                area.current?.focus();
              }}
            />
          </div>
        )}
        {removed?.after === history.document && (
          <div className="border-line bg-bg flex items-center gap-2 border-b px-4 py-1">
            <p className="min-w-0 flex-1 text-sm wrap-anywhere">
              {`Seite „${removed.name}“ gelöscht.`}
            </p>
            <Button
              onClick={() => {
                setRemoved(null);
                step("undo");
                area.current?.focus();
              }}
            >
              Zurückholen
            </Button>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <div
            id="app-editor-side-blocks"
            className={`${panel} border-r ${side === "blocks" ? "flex" : "hidden"}`}
          >
            <PageList
              {...{ pages, isReadOnly }}
              currentId={page?.id}
              baseId={baseId}
              tables={options.tables}
              pathOf={(id) => baseAppEditorPath(workspaceId, appId, id)}
              onOpen={showPage}
              onAdd={createPage}
              onMove={shift}
              onRename={renamePage}
              onRemove={deletePage}
            />
            <SignInEntry
              href={baseAppEditorPath(workspaceId, appId, SIGN_IN_ID)}
              isOpen={isSignIn}
              onOpen={() => showPage(SIGN_IN_ID)}
            />
            {page && !isReadOnly && (
              <BlockList
                {...{ page, options }}
                onAdd={(kind) => add(kind)}
                onPick={pickNew}
              />
            )}
          </div>
          <main
            id={CONTENT_ID}
            ref={area}
            tabIndex={-1}
            onClick={({ target }) => {
              const at = target as Element;
              const id = at.closest<HTMLElement>("[data-block]")?.dataset.block;
              if (id) {
                frameIn(grid.current, id)?.focus({ preventScroll: true });
                select(id, false);
              } else if (!at.closest("a, button, input, [data-entry]")) {
                select(null, false);
              }
            }}
            className="bg-ground min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-5 outline-none [overflow-anchor:none] xl:p-6"
          >
            {isSignIn ? (
              <div data-preview={device} className={previewClass}>
                <h2 className="text-[1.375rem] leading-7 font-semibold">
                  Anmeldeseite
                </h2>
                <SignInPreview
                  app={app}
                  page={history.document.signIn}
                  hasPicture={
                    !draft.gaps.some(
                      ({ part, id }) =>
                        part === "picture" && id === signInFileId,
                    )
                  }
                />
              </div>
            ) : page ? (
              <div data-preview={device} className={previewClass}>
                <h2 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
                  {page.name}
                </h2>
                <EditorPage
                  // Another table has other entries, once it is stored.
                  key={`${page.id} ${storedTable ?? ""}`}
                  {...{ workspaceId, appId, page, draft }}
                >
                  {(entry) => (
                    <EditorGrid
                      {...{ page, contents, entry, selectedId, isReadOnly }}
                      {...{ drag, focusNextRef }}
                      isStacked={device === "phone"}
                      onRefused={setSaid}
                      ref={grid}
                      onPick={pickUp}
                      onPlace={put}
                      onRemove={remove}
                      onSelect={select}
                    />
                  )}
                </EditorPage>
              </div>
            ) : pages.length > 0 ? (
              <EmptyState title="Diese Seite gibt es nicht mehr">
                Wähle eine andere in der Liste der Seiten.
              </EmptyState>
            ) : (
              <EmptyState title="Noch keine Seiten">
                {isReadOnly
                  ? "Diese App hat noch keine Seite, auf der etwas stehen kann."
                  : "Lege unter „Seiten“ die erste Seite an."}
              </EmptyState>
            )}
          </main>
          <aside
            id="app-editor-side-settings"
            ref={settings}
            tabIndex={-1}
            aria-label="Einstellungen"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !selected) return;
              // Back to the block that they are about.
              frameIn(grid.current, selected.id)?.focus();
            }}
            className={`${panel} border-l outline-none ${side === "settings" ? "flex" : "hidden"}`}
          >
            {isSignIn ? (
              <SignInSettings
                {...{ baseId, appId, isReadOnly }}
                color={app.color}
                seen={app.signIn}
                page={history.document.signIn}
                problems={problemsAt(state.problem, null, null)}
                onChange={(work, gesture) =>
                  edit((document) => changeSignIn(document, work), gesture)
                }
              />
            ) : page && selected ? (
              <BlockSettings
                {...{ page, options, isReadOnly }}
                ownFields={ownFields(history.document)}
                recent={recentColors(history.document)}
                problems={problemsAt(state.problem, page.id, selected.id)}
                block={selected}
                onChange={(work, gesture) => change(work, selected.id, gesture)}
                onPlace={put}
                onRemove={remove}
              />
            ) : (
              page && (
                <PageSettings
                  {...{ page, options, isReadOnly }}
                  problems={problemsAt(state.problem, page.id, null)}
                  onChange={changeThePage}
                  onTable={(work) => {
                    changeThePage(work);
                    session.save();
                  }}
                  onRemove={() => deletePage(page.id)}
                />
              )
            )}
          </aside>
        </div>
        <ConnectionBanner connection={connection} />
        <div
          ref={chip}
          hidden
          aria-hidden="true"
          data-drag-label
          className="bg-surface border-control rounded-control pointer-events-none fixed z-40 border px-3 py-2 text-sm shadow-lg"
        />
      </div>
      <p role="status" className="sr-only">
        {[said, state.news, done].filter(Boolean).join(" ")}
      </p>
      {sheet === "access" && (
        <AppAccessSheet
          baseId={baseId}
          app={{ id: appId, name: app.name }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "publish" && (
        <PublishSheet
          {...{ workspaceId, appId, session, options }}
          document={history.document}
          onClose={() => setSheet(null)}
          onPublished={() => {
            setSheet(null);
            setDone(
              "Veröffentlicht. Alle mit Zugang sehen jetzt diese Fassung.",
            );
          }}
        />
      )}
      {sheet === "versions" && (
        <VersionsSheet
          {...{ workspaceId, appId, session, options, isReadOnly }}
          onClose={() => setSheet(null)}
          onRestored={(number) => {
            setSheet(null);
            setSelectedId(null);
            const { pages } = session.getState().history.document;
            if (
              pageId !== null &&
              !isSignIn &&
              !pages.some(({ id }) => id === pageId)
            ) {
              openPage(pages[0]?.id ?? null, true);
            }
            setDone(
              `Fassung ${number} ist jetzt der Entwurf. Veröffentlicht wurde nichts.`,
            );
          }}
        />
      )}
      {asksToLeave && (
        <ConfirmSheet
          title="Editor verlassen?"
          confirm="Trotzdem verlassen"
          onClose={() => setAsksToLeave(false)}
          onConfirm={() => {
            dropDraft(accountId, appId);
            router.push(leaveTo);
          }}
        >
          Deine letzten Änderungen am Entwurf sind nicht gespeichert und gehen
          verloren, wenn du jetzt gehst.
        </ConfirmSheet>
      )}
    </>
  );
}
