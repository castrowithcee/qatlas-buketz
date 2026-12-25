"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { keepFilesOut } from "../editor/files/keep-out";
import { followChanges, type Change } from "../follow-changes";
import { Notice } from "../form";
import { useLazyComponent } from "../use-lazy-component";
import { BaseFrame, BaseName } from "./base-frame";
import type { NamedButton } from "./button-sheet";

/** What a block shows of its base in place of the entries. */
export type LivePart =
  { type: "form"; formId: string } | ({ type: "button" } & NamedButton);

/** A block of a page that shows a base, or a part of it. */
export type LiveBase = {
  /** Where its entries stand. */
  element: HTMLElement;
  baseId: string;
  viewId?: string;
  part?: LivePart;
  name: string;
  /** Shows another view from now on. Missing where the page is only read. */
  setView?: (viewId: string) => void;
  /** The same for the part. */
  setPart?: (part: LivePart) => void;
};

/** What of a base neither its name nor its view tells. The entries follow their changes themselves. */
const ELSEWHERE = ["base_entry", "base_comment", "base_entry_files"];
/** Made for one place on some page. */
const OF_PLACES = ["base_page_view", "base_page_form"];

/** The entries of the bases that a page shows, each in its block. */
export function LiveBases({
  workspaceId,
  pageId,
  bases,
  isPageLocked = false,
  onChange,
}: {
  workspaceId: string;
  pageId: string;
  bases: readonly LiveBase[];
  /** What is chosen in a base is not kept on the page then. */
  isPageLocked?: boolean;
  /** One of them may have another name by now, be hidden or be there again. */
  onChange: () => void;
}) {
  /** Also those that were shown before, which can come back. */
  const known = useRef(new Set<string>());
  /** The views and forms that are made for places on pages, and the entries of buttons. */
  const named = useRef(new Set<string | undefined>());
  useEffect(() => {
    for (const { baseId } of bases) known.current.add(baseId.toLowerCase());
    named.current = new Set(
      bases.map(({ viewId, part }) =>
        part?.type === "form"
          ? part.formId
          : part?.type === "button"
            ? part.entryId
            : viewId,
      ),
    );
  }, [bases]);
  const [round, setRound] = useState(0);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    let isNamed = false;
    let isShown = false;
    // The first one says only that the stream has begun, as the blocks do with what they load.
    let isFirst = true;
    const following = followChanges({
      workspaceId,
      concerns({ type, id, baseId, kind }: Change) {
        const isAccess = kind.startsWith("access_");
        const isOwn =
          known.current.has(baseId ?? "") &&
          (named.current.has(id) ||
            (!ELSEWHERE.includes(type) && !OF_PLACES.includes(type)));
        isNamed ||= isAccess || (isOwn && ["base", "symbol"].includes(type));
        isShown ||= isAccess || isOwn;
        return isAccess || isOwn;
      },
      refresh() {
        following.refreshed();
        const hasMissed = !isNamed && !isShown && !isFirst;
        isFirst = false;
        if (isNamed || hasMissed) latest.current();
        if (isShown || hasMissed) setRound((count) => count + 1);
        isNamed = isShown = false;
      },
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId]);
  return bases.map((base) =>
    createPortal(
      <Block
        workspaceId={workspaceId}
        pageId={pageId}
        base={base}
        isPageLocked={isPageLocked}
        round={round}
      />,
      base.element,
      keyOf(base.element),
    ),
  );
}

const keys = new WeakMap<HTMLElement, string>();
let given = 0;
function keyOf(element: HTMLElement): string {
  const key = keys.get(element) ?? `base ${++given}`;
  keys.set(element, key);
  return key;
}

/** How far below the window a block begins to load. */
const AHEAD = "400px 0px";

/** Keeps what is read in its place when a block above it gets the height of its entries. */
function holdPlace(element: HTMLElement): () => void {
  if (CSS.supports("overflow-anchor", "auto")) return () => {};
  let height = element.offsetHeight;
  const observer = new ResizeObserver(() => {
    const change = element.offsetHeight - height;
    height += change;
    // Later it is somebody who changes it.
    if (element.querySelector("[aria-busy=false]")) observer.disconnect();
    if (element.getBoundingClientRect().top >= 0) return;
    let around = element.parentElement;
    while (around && !/auto|scroll/.test(getComputedStyle(around).overflowY)) {
      around = around.parentElement;
    }
    (around ?? document.scrollingElement!).scrollTop += change;
  });
  observer.observe(element);
  return () => observer.disconnect();
}

const loadView = () => import("./base-view").then(({ BaseView }) => BaseView);
const loadPart = () => import("./part-view").then(({ PartView }) => PartView);

/** Nothing of a block is loaded before it comes near. */
function Block({
  workspaceId,
  pageId,
  base,
  isPageLocked,
  round,
}: {
  workspaceId: string;
  pageId: string;
  base: LiveBase;
  isPageLocked: boolean;
  round: number;
}) {
  const { element, baseId, viewId, name, setView, part, setPart } = base;
  const [isNear, setNear] = useState(false);
  useEffect(() => {
    if (isNear) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) setNear(true);
      },
      { rootMargin: AHEAD },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, isNear]);
  useEffect(() => holdPlace(element), [element]);
  const { Component: View, hasFailed } = useLazyComponent(
    isNear && !part,
    loadView,
  );
  const { Component: Part, hasFailed: lacksPart } = useLazyComponent(
    isNear && part !== undefined,
    loadPart,
  );
  if (part) {
    return (
      <div {...keepFilesOut} className="contents">
        {Part ? (
          <Part
            {...{ workspaceId, pageId, baseId, name, isPageLocked, round }}
            part={part}
            onChange={setPart}
          />
        ) : (
          <p role="status" className="text-muted text-sm">
            {lacksPart
              ? "Das konnte nicht geladen werden. Lade die Seite neu."
              : part.type === "form"
                ? "Formular wird geladen."
                : part.label}
          </p>
        )}
      </div>
    );
  }
  return (
    // Not the text of the page, so none of its rules for files apply.
    <div {...keepFilesOut} className="contents">
      {View ? (
        <View
          key={baseId}
          workspaceId={workspaceId}
          pageId={pageId}
          baseId={baseId}
          viewId={viewId}
          name={name}
          setView={setView}
          isPageLocked={isPageLocked}
          round={round}
        />
      ) : (
        <BaseFrame
          name={name}
          isBusy={!hasFailed}
          bar={<BaseName workspaceId={workspaceId} id={baseId} name={name} />}
        >
          {hasFailed && (
            <Notice tone="error">
              Die Base konnte nicht geladen werden. Lade die Seite neu.
            </Notice>
          )}
        </BaseFrame>
      )}
    </div>
  );
}

const SELECTOR = "[data-block][data-base]";
const OF_BASE = "[data-block=base], [data-block=form], [data-block=button]";
/** Until then the editor takes the place of the HTML, unless it cannot. */
const EDITOR_MS = 4_000;

function partIn({ dataset }: HTMLElement): LivePart | undefined {
  const { block, form, field, entry, label } = dataset;
  return block === "form"
    ? { type: block, formId: form! }
    : block === "button"
      ? { type: block, fieldId: field!, entryId: entry!, label: label! }
      : undefined;
}

/** The base that a block of the HTML names, with a place for its entries. */
function liveIn(block: HTMLElement): LiveBase {
  const { base, view } = block.dataset;
  let element = block.querySelector<HTMLElement>(":scope > [data-live-base]");
  if (!element) {
    element = document.createElement("div");
    element.dataset.liveBase = "";
    block.append(element);
  }
  const name = block.querySelector("a")?.textContent ?? "Base";
  return { element, baseId: base!, viewId: view, part: partIn(block), name };
}

/**
 * The entries of the bases in the HTML of a page, which stands before this one. `isWaiting`: an editor is on its
 * way that shows them itself.
 */
export function LiveBasesInHtml({
  workspaceId,
  pageId,
  isWaiting,
}: {
  workspaceId: string;
  pageId: string;
  isWaiting: boolean;
}) {
  const router = useRouter();
  const mark = useRef<HTMLSpanElement>(null);
  const [bases, setBases] = useState<LiveBase[]>([]);
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setLate(true), EDITOR_MS);
    return () => clearTimeout(timer);
  }, [isWaiting]);
  const isDue = !isWaiting || isLate;
  useEffect(() => {
    if (!isDue) return;
    const around = mark.current!.parentElement!;
    // Another text of the page brings other elements.
    const observer = new MutationObserver(find);
    function find() {
      for (const element of [around, around.querySelector(".page-content")]) {
        if (element) observer.observe(element, { childList: true });
      }
      const found = [...around.querySelectorAll<HTMLElement>(SELECTOR)].map(
        liveIn,
      );
      setBases((now) => (now.length + found.length === 0 ? now : found));
    }
    find();
    return () => observer.disconnect();
  }, [isDue]);
  const refresh = useCallback(() => {
    // Also one that was hidden so far. Most pages have none.
    const text = mark.current?.parentElement;
    if (isDue && text?.querySelector(OF_BASE)) router.refresh();
  }, [isDue, router]);
  return (
    <>
      <span ref={mark} hidden />
      <LiveBases
        workspaceId={workspaceId}
        pageId={pageId}
        bases={bases}
        onChange={refresh}
      />
    </>
  );
}
