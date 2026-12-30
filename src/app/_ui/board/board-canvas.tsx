"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MAX_ELEMENT_BYTES, MAX_ELEMENTS } from "@/lib/boards/format/limits";
import type { BoardLook } from "@/lib/boards/format/look";
import { isOwnAddress } from "@/lib/boards/own-address";
import { Button } from "../button";
import { useTheme } from "../theme-switch";
import { useLazyComponent } from "../use-lazy-component";
import { useMedia } from "../use-media";
import type { BoardEditor, BoardImages } from "./board-editor";
import type { BoardEnd, BoardLoss } from "./board-session";
import { connectEditor, type Refusal } from "./connect-editor";
import { storedImages, type ImageTarget } from "./image-files";
import { loadSurface } from "./load-surface";
import type { OpenBoard } from "./open-board";

/** From here on the board may be slow on an old device. */
export const MANY_ELEMENTS = 5_000;

const END: Record<BoardEnd, string> = {
  gone: "Dieses Board gibt es nicht mehr, oder du darfst es nicht mehr sehen.",
  signed_out: "Du bist abgemeldet und kannst hier gerade nicht zeichnen.",
  full: "Gerade haben zu viele Personen Boards offen. Versuche es gleich noch einmal.",
  outdated: "Qatlas One wurde aktualisiert. Lade die Seite neu.",
  newer_board:
    "Dieses Board wurde mit einer neueren Version von Qatlas One gezeichnet und lässt sich hier nicht öffnen.",
};

/** Where a guest has to be told something else. */
const GUEST_END: Partial<Record<BoardEnd, string>> = {
  full: "Gerade sind zu viele Gäste da. Versuche es gleich noch einmal.",
};

const LOSS: Record<BoardLoss, string> = {
  read_only:
    "Du darfst dieses Board nur noch ansehen. Deine letzten Änderungen wurden nicht gespeichert.",
  refused:
    "Deine letzten Änderungen ließen sich nicht speichern. Du siehst den gespeicherten Stand.",
  too_large:
    "Das Board ist voll. Deine letzten Änderungen wurden nicht gespeichert, du siehst den gespeicherten Stand.",
};

const count = (value: number) => value.toLocaleString("de-DE");

const REFUSED: Record<Refusal, string> = {
  too_many_elements: `Ein Board hat höchstens ${count(MAX_ELEMENTS)} Elemente. Was darüber hinausgeht, wurde nicht übernommen.`,
  element_too_large: `Ein Element darf höchstens ${count(MAX_ELEMENT_BYTES / 1000)} KB groß sein. Zeichne eine lange Linie in mehreren Teilen.`,
  link: "Dieser Link ist nicht erlaubt. Möglich sind Adressen mit http, https, mailto oder tel.",
  invalid: "Das ließ sich nicht auf das Board übernehmen.",
};

/**
 * The drawing surface of an open board, with everything to be told about it. Fills the height of its parent. Needs the
 * ID of the board as its key, because the steps that can be undone belong to one board.
 */
export function BoardCanvas({
  board,
  name,
  look,
  target,
  onLook,
  guest,
  autoFocus = true,
  onEscape,
}: {
  board: OpenBoard;
  /** Of the board, for a screen reader. */
  name: string;
  /** As it is stored now. */
  look: BoardLook;
  /** Where images go that are added here. Null when none can be added. */
  target: ImageTarget | null;
  /** The background or the grid was changed here and has to be stored. Left out, nobody can change them here. */
  onLook?: (change: Partial<BoardLook>) => void;
  /**
   * For somebody without an account: nothing here leads into the app or asks it for anything. The images come from
   * here instead of `target`, stable between renders.
   */
  guest?: { images: BoardImages };
  /** False while something outside is being typed. */
  autoFocus?: boolean;
  /** Escape that the surface does not need itself. Stable between renders. */
  onEscape?: () => void;
}) {
  const router = useRouter();
  const { document, presence, canEdit, isOffline, end, loss, save, store } =
    board;
  const { Component: Surface, hasFailed } = useLazyComponent(true, loadSurface);
  const theme = useTheme("system");
  const isSystemDark = useMedia("(prefers-color-scheme: dark)");
  const isDark = theme === "system" ? isSystemDark : theme === "dark";

  const [editor, setEditor] = useState<BoardEditor | null>(null);
  const [notice, setNotice] = useState("");
  const [elements, setElements] = useState(0);
  const [isWarned, setWarned] = useState(false);
  const isWritable = canEdit && end === null;

  const { kind, id: placeId, maxFileBytes } = target ?? {};
  const guestImages = guest?.images;
  const isGuest = guest !== undefined;
  const images = useMemo(
    () =>
      guestImages ??
      storedImages(
        kind && placeId && maxFileBytes !== undefined
          ? { kind, id: placeId, maxFileBytes }
          : null,
      ),
    [guestImages, kind, placeId, maxFileBytes],
  );

  const writable = useRef(isWritable);
  useEffect(() => {
    writable.current = isWritable;
  }, [isWritable]);

  const collect = useRef<() => void>(undefined);
  // The surface forgets its elements when it goes away, before any effect ends.
  useLayoutEffect(() => () => collect.current?.(), []);

  const hasFitted = useRef(false);
  useEffect(() => {
    if (!editor || !document) return;
    const connection = connectEditor({
      editor,
      document,
      edit: store.edit,
      isWritable: () => writable.current,
      onRefused: (reasons) => setNotice(REFUSED[[...reasons][0]!]),
      onCount: setElements,
    });
    // Not again when the board comes in another document.
    if (!hasFitted.current) editor.fit();
    hasFitted.current = true;
    collect.current = connection.collect;
    const stopCollecting = store.onCollect(connection.collect);
    return () => {
      stopCollecting();
      connection.stop();
    };
  }, [editor, document, store]);

  useEffect(() => {
    if (!editor || !presence) return;
    let frame: number | undefined;
    const show = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        editor.showFigures(presence.getFigures());
      });
    };
    show();
    const stops = [presence.onMove(show), editor.onMove(presence.setOwn)];
    return () => {
      stops.forEach((stop) => stop());
      if (frame !== undefined) cancelAnimationFrame(frame);
      editor.showFigures([]);
    };
  }, [editor, presence]);

  const { background, gridSize, gridEnabled } = look;
  useEffect(() => {
    editor?.showLook({ background, gridSize, gridEnabled });
  }, [editor, background, gridSize, gridEnabled]);
  useEffect(
    () => (onLook ? editor?.onLook(onLook) : undefined),
    [editor, onLook],
  );

  // The server knows better than this page what the account still may see and do.
  const isGone = end === "gone";
  const wasWritable = useRef(false);
  useEffect(() => {
    const isLess = isGone || (wasWritable.current && !canEdit);
    if (isLess && !isGuest) router.refresh();
    wasWritable.current = canEdit;
  }, [isGone, canEdit, isGuest, router]);

  useEffect(() => {
    if (!onEscape) return;
    const listen = (event: KeyboardEvent) => {
      const { key, target } = event;
      if (key !== "Escape" || event.defaultPrevented) return;
      // Sheets, menus and fields close themselves with it.
      if (globalThis.document.querySelector("dialog[open]")) return;
      const field = "[popover], input, textarea, [contenteditable]";
      if (target instanceof Element && target.closest(field)) return;
      if (!editor?.needsEscape()) onEscape();
    };
    // Before the surface, which would have ended its selection by then.
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, [editor, onEscape]);

  const openLink = useCallback(
    (link: string) => {
      const url = new URL(link, window.location.origin);
      if (isGuest && isOwnAddress(link)) return;
      if (url.origin === window.location.origin) {
        router.push(url.pathname + url.search + url.hash);
      } else window.open(url, "_blank", "noopener,noreferrer");
    },
    [isGuest, router],
  );

  const isShown = document !== null && Surface !== undefined;
  return (
    <section
      aria-label={`Zeichenfläche ${name}`}
      data-no-edge-back
      className="bg-bg relative h-full min-h-0 overflow-hidden"
    >
      {Surface && !isGone && (
        // Kept while the board is loaded, so that it is there with the first element. Not invisible, or it could not take
        // the focus.
        <div
          className={
            document ? "h-full" : "pointer-events-none h-full opacity-0"
          }
        >
          <Surface
            onReady={setEditor}
            isWritable={isWritable}
            autoFocus={autoFocus}
            colorScheme={isDark ? "dark" : "light"}
            images={images}
            hidesLink={isGuest ? isOwnAddress : undefined}
            canSetLook={onLook !== undefined}
            onOpenLink={openLink}
            onNotice={setNotice}
          />
        </div>
      )}
      {isShown && isWritable && elements === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-content-center p-4 text-center">
          <h2 className="text-base font-semibold">Leere Fläche</h2>
          <p className="text-muted">Wähle oben ein Werkzeug und leg los.</p>
        </div>
      )}
      <div
        role="status"
        className="pointer-events-none absolute inset-x-0 bottom-20 z-10 flex flex-col items-center gap-2 px-4"
      >
        {end ? (
          <Message
            action={
              end === "outdated" ? (
                <Button onClick={() => window.location.reload()}>
                  Neu laden
                </Button>
              ) : end === "full" || end === "signed_out" ? (
                <Button onClick={store.retry}>Erneut versuchen</Button>
              ) : null
            }
          >
            {(isGuest && GUEST_END[end]) || END[end]}
            {!isGone &&
              save !== "confirmed" &&
              (isGuest
                ? " Was du zuletzt gezeichnet hast, ist nur in diesem Fenster."
                : " Was du gezeichnet hast, liegt auf diesem Gerät und geht nicht verloren.")}
          </Message>
        ) : hasFailed ? (
          <Message
            action={
              <Button onClick={() => window.location.reload()}>
                Neu laden
              </Button>
            }
          >
            Die Zeichenfläche konnte nicht geladen werden.
          </Message>
        ) : save === "failed" ? (
          <Message>
            Deine Änderungen sind nur in diesem Fenster und noch nicht
            gespeichert. Lass es offen, bis die Verbindung wieder da ist.
          </Message>
        ) : isOffline ? (
          <Message>
            {!isShown
              ? "Keine Verbindung. Sobald sie da ist, erscheint das Board von selbst."
              : canEdit
                ? isGuest
                  ? "Keine Verbindung. Lass das Fenster offen, dann wird gespeichert, was du weiter zeichnest, sobald sie wieder da ist."
                  : "Keine Verbindung. Du kannst weiterzeichnen. Deine Änderungen liegen auf diesem Gerät und werden gespeichert, sobald die Verbindung wieder da ist."
                : "Keine Verbindung. Was andere ändern, erscheint, sobald sie wieder da ist."}
          </Message>
        ) : !isShown ? (
          <Message>Das Board wird geladen.</Message>
        ) : null}
        {loss && (
          <Message action={<Close onClick={store.dismissLoss} />}>
            {LOSS[loss]}
          </Message>
        )}
        {notice && (
          <Message action={<Close onClick={() => setNotice("")} />}>
            {notice}
          </Message>
        )}
        {isShown && isWritable && elements >= MANY_ELEMENTS && !isWarned && (
          <Message action={<Close onClick={() => setWarned(true)} />}>
            Dieses Board hat {count(elements)} von höchstens{" "}
            {count(MAX_ELEMENTS)} Elementen. Auf älteren Geräten kann es langsam
            werden.
          </Message>
        )}
      </div>
    </section>
  );
}

const Close = ({ onClick }: { onClick: () => void }) => (
  <Button look="quiet" icon="close" label="Schließen" onClick={onClick} />
);

function Message({
  action,
  children,
}: {
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="border-control bg-surface rounded-box pointer-events-auto flex max-w-lg flex-wrap items-center gap-2 border p-3 text-sm">
      <p className="min-w-0 flex-1 basis-60">{children}</p>
      {action}
    </div>
  );
}
