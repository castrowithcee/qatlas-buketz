"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { keepFilesOut } from "../editor/files/keep-out";
import { Notice } from "../form";
import {
  elementKey,
  placeIn,
  useBlockChanges,
  useBlocksInHtml,
  useCameNear,
} from "../live-blocks";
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
  const round = useBlockChanges(
    workspaceId,
    ({ type, id, baseId, kind }) => {
      const isAccess = kind.startsWith("access_");
      const isOwn =
        known.current.has(baseId ?? "") &&
        (named.current.has(id) ||
          (!ELSEWHERE.includes(type) && !OF_PLACES.includes(type)));
      return {
        named: isAccess || (isOwn && ["base", "symbol"].includes(type)),
        shown: isAccess || isOwn,
      };
    },
    onChange,
  );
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
      elementKey(base.element),
    ),
  );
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
  const isNear = useCameNear(element);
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
  const element = placeIn(block, "data-live-base");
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
  const { blocks, isDue } = useBlocksInHtml(mark, SELECTOR, liveIn, isWaiting);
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
        bases={blocks}
        onChange={refresh}
      />
    </>
  );
}
