"use client";

import Link from "next/link";
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { OpenAs } from "@/lib/accounts/open-as-rules";
import { Button, buttonClass } from "./button";
import { Icon } from "./icons";
import { OpenAsMenu, useOpenAs } from "./open-as";
import { ConnectionBanner } from "./live-place";
import { ConnectionTold } from "./save-state";
import { closeRequests, useDialog } from "./sheet";
import { UndoHost } from "./undo";
import { useMedia } from "./use-media";

// The breakpoints of the md: and lg: classes.
const NOT_A_PHONE = "(min-width: 48rem)";
const WIDE = "(min-width: 64rem)";

/** The places around the choice in the head, null until they are there. Undefined outside of an item. */
const HeadContext = createContext<
  { before: HTMLElement | null; after: HTMLElement | null } | undefined
>(undefined);

/** Puts what belongs to the content into the head of the item around it; without one it stays. */
export function ItemActions({
  isFirst = false,
  children,
}: {
  /** Before the menu "Öffnen als" instead of behind it. */
  isFirst?: boolean;
  children: ReactNode;
}) {
  const places = useContext(HeadContext);
  if (!places) return children;
  const place = isFirst ? places.before : places.after;
  if (place) return createPortal(children, place);
  // Without JavaScript the head stays empty.
  return <div className="hidden noscript:contents">{children}</div>;
}

/** Whether an item lies over the view it was opened from, whatever it is shown as. */
export const isItemOver = (as?: OpenAs) =>
  document.querySelector(
    as ? `dialog[data-open-as="${as}"]` : "dialog[data-open-as]",
  ) !== null;

/** Head and content of an item, the same in every shape. */
function ItemFrame({
  isWhole,
  isNarrow = false,
  current,
  onChoose,
  head,
  close,
  className,
  ahead,
  children,
}: {
  isWhole: boolean;
  /** Its actions show only their signs. */
  isNarrow?: boolean;
  current: OpenAs;
  onChoose: (next: OpenAs) => void;
  head: ReactNode;
  /** On the left it is a way back. */
  close: ReactNode;
  /** Of the content. */
  className: string;
  ahead?: ReactNode;
  children: ReactNode;
}) {
  const [before, setBefore] = useState<HTMLElement | null>(null);
  const [after, setAfter] = useState<HTMLElement | null>(null);
  const places = useMemo(() => ({ before, after }), [before, after]);
  const content = useRef<HTMLDivElement>(null);
  const isAhead = ahead !== undefined;
  useLayoutEffect(() => {
    // What is hidden loses the focus, and without it Escape closes nothing.
    if (isAhead && content.current!.contains(document.activeElement)) {
      content.current!.closest("dialog")?.focus();
    }
  }, [isAhead]);
  const room = `flex flex-1 flex-col gap-4 px-(--inset) py-2 pb-[max(1rem,env(safe-area-inset-bottom))] has-data-pinned:pb-0 ${isWhole ? "*:mx-auto *:w-full *:max-w-[67.5rem]" : ""} ${className}`;
  return (
    <>
      <header
        data-narrow={isNarrow || undefined}
        className={`flex min-h-14 shrink-0 items-center gap-2 py-1 pr-3 ${isWhole ? "pl-1 md:pr-6 md:pl-4" : "pl-(--inset)"}`}
      >
        {isWhole && close}
        {head}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <div ref={setBefore} hidden={isAhead} className="contents" />
          <OpenAsMenu current={current} onChoose={onChoose} />
          <div ref={setAfter} hidden={isAhead} className="contents" />
          {!isWhole && close}
        </div>
      </header>
      {isAhead && (
        <div aria-busy="true" className={room}>
          {ahead}
        </div>
      )}
      <div ref={content} hidden={isAhead} className={room}>
        <HeadContext value={places}>{children}</HeadContext>
      </div>
    </>
  );
}

const SHAPE = {
  // Centred, and on a phone all of the window.
  sheet:
    "backdrop:bg-scrim md:rounded-sheet m-0 h-dvh max-h-none w-full max-w-none shadow-lg [--inset:1.25rem] max-md:pt-[env(safe-area-inset-top)] md:m-auto md:h-fit md:max-h-[88dvh] md:max-w-md",
  // Flush within the content area of AppFrame, below its bar and with its margin of 0.5rem.
  side: "border-line rounded-r-content fixed top-(--top-bar) right-2 bottom-2 left-auto z-30 m-0 h-[calc(100dvh-var(--top-bar)-0.5rem)] max-h-none w-(--panel-width) max-w-full border pr-[env(safe-area-inset-right)] [--inset:1.25rem]",
  popup:
    "border-line rounded-sheet backdrop:bg-scrim m-auto h-[min(88dvh,53.75rem)] max-h-none w-[min(51.25rem,calc(100vw-3rem))] max-w-none border shadow-lg [--inset:2.25rem]",
  // The content area below the head of its place, with its border of 1px. It lies in front of the
  // hidden view and behind everything that floats.
  whole:
    "rounded-content pointer-events-auto sticky inset-x-auto top-[calc(var(--top-bar)+1px+var(--place-head,0px))] z-1 m-0 h-[calc(100dvh-var(--top-bar)-0.5rem-2px-var(--place-head,0px))] max-h-none w-full max-w-none pr-[env(safe-area-inset-right)] [--inset:1.5rem]",
};

/**
 * An item that was opened from a view: beside it, over it, or as a whole page in its place, as the
 * account wants it. All of them are the same elements, so that changing between them, by choice or
 * with the width of the window, keeps everything in the item. Render it only while it is open.
 */
export function ItemSheet({
  title,
  head,
  onClose,
  ahead,
  children,
}: {
  /** Names the dialog. */
  title: string;
  /** What the item belongs to. */
  head: ReactNode;
  onClose: () => void;
  /** Stands for another item that is still loading. The content stays as it is, out of sight. */
  ahead?: ReactNode;
  children: ReactNode;
}) {
  const { openAs, choose } = useOpenAs();
  const isPhone = !useMedia(NOT_A_PHONE);
  const isWide = useMedia(WIDE);
  const shape =
    isPhone || (openAs === "side" && !isWide) ? ("sheet" as const) : openAs;
  const isWhole = shape === "whole";
  const isModal = shape === "sheet" || shape === "popup";
  const connection = useContext(ConnectionTold);
  const ref = useDialog(isModal);
  const titleId = useId();
  const requests = closeRequests(onClose);
  return (
    // As large as the content area: the dialog sticks to the window in it.
    <div
      className={isWhole ? "pointer-events-none absolute inset-0" : "contents"}
    >
      <dialog
        ref={ref}
        tabIndex={-1}
        aria-labelledby={titleId}
        data-open-as={shape}
        {...requests}
        // A page does not close with Escape.
        onKeyDown={isWhole ? undefined : requests.onKeyDown}
        onClick={isModal ? requests.onClick : undefined}
        className={`bg-bg text-fg flex-col overflow-hidden open:flex ${SHAPE[shape]}`}
      >
        <h2 id={titleId} className="sr-only">
          {title}
        </h2>
        <ItemFrame
          isWhole={isWhole}
          isNarrow={shape === "sheet" || shape === "side"}
          current={openAs}
          onChoose={choose}
          head={head}
          close={
            <Button
              look="quiet"
              icon={isWhole ? "back" : "close"}
              label="Schließen"
              data-edge-back
              onClick={onClose}
            />
          }
          className="min-h-0 overflow-y-auto overscroll-contain has-data-pinned:scroll-pb-(--pinned-bar)"
          ahead={ahead}
        >
          {children}
        </ItemFrame>
        {/* Those of the app lie behind it. */}
        {isModal && <UndoHost inSheet />}
        {isModal && connection && <ConnectionBanner connection={connection} />}
      </dialog>
    </div>
  );
}

/** A click that a link may take for itself, instead of another tab or window. */
export const isPlainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/** An item that was opened by its address, always as a whole page. */
export function ItemPage({
  view,
  inView,
  head,
  children,
}: {
  /** Address of the view it belongs to: the way out, and what it lies over as anything else. */
  view: string;
  /** The view is this page itself, which shows it without being loaded. Whatever stands beside the item is hidden. */
  inView?: { close: () => void; openOver: () => void };
  head: ReactNode;
  children: ReactNode;
}) {
  const { choose, openOver } = useOpenAs();
  return (
    <div
      data-open-as="whole"
      data-in-view={inView ? "" : undefined}
      data-flush
      // As high as the window below the head of its place.
      className="flex min-w-0 flex-1 flex-col [--inset:1rem] md:min-h-[calc(100dvh-var(--top-bar)-0.5rem-2px-var(--place-head,7.5rem))] md:[--inset:1.5rem]"
    >
      <ItemFrame
        isWhole
        current="whole"
        onChoose={(next) => {
          choose(next);
          if (next === "whole") return;
          if (inView) inView.openOver();
          else openOver(view);
        }}
        head={head}
        close={
          <Link
            href={view}
            onClick={(event) => {
              if (!inView || !isPlainClick(event)) return;
              event.preventDefault();
              inView.close();
            }}
            aria-label="Schließen"
            data-tip="Schließen"
            data-edge-back
            className={buttonClass("quiet", "square")}
          >
            <Icon name="back" />
          </Link>
        }
        className="min-w-0"
      >
        {children}
      </ItemFrame>
    </div>
  );
}
