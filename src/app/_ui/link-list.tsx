"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { LinkKind } from "@/lib/links/address";
import {
  Hidden,
  NO_ANSWER,
  useSend,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import {
  CloseAdd,
  PartHeading,
  shownClass,
  useAddPanel,
  useInAddScope,
} from "./add-part";
import { BoardCard } from "./boards/board-card";
import { Button, buttonClass } from "./button";
import { controlClass } from "./choice";
import { Notice } from "./form";
import { Icon } from "./icons";
import {
  changeLinkAction,
  searchTargetsAction,
  type LinkAnswer,
  type TargetsAnswer,
} from "./link-actions";
import { LINK_ASKED } from "./link-ask";
import { KIND_NAMES, RESTRICTED_NOTE, showsBoards } from "./link-targets";
import { RemoveAction } from "./row-actions";
import { Disclosure, sectionClass, sectionHeading } from "./section";
import { Status, type StatusLook } from "./status";
import { ShortId } from "./short-id";
import { Sign, type ObjectSymbol } from "./symbol";
import { useFieldError } from "./field-error";

export type LinkItem = {
  kind: LinkKind;
  id: string;
  title: string;
  /** Of a task alone. */
  shortId?: string | null;
  symbol?: ObjectSymbol | null;
  href: string | null;
  manual: boolean;
  /** Whether a text names it, and where, if that is known. */
  named: { href: string | null } | null;
  status: ({ name: string } & StatusLook) | null;
  /** Of a board: what it looks like and the name of its place. */
  board?: { picture: string; place: string } | null;
};

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });
const lostSearch = (form: FormData) => ({
  status: "refused" as const,
  query: String(form.get("query") ?? ""),
  message: NO_ANSWER,
});

const GROUPS: [LinkKind, string][] = [
  ["task", "Aufgaben"],
  ["page", "Seiten"],
  ["board", "Boards"],
  ["base_entry", "Einträge"],
  ["project", "Projekte"],
  ["teamspace", "Teamspaces"],
];

/** Nothing before a task, which has its status. */
const LinkSign = ({
  kind,
  id,
  symbol,
}: Pick<LinkItem, "kind" | "id" | "symbol">) =>
  kind === "task" || kind === "base_entry" ? null : (
    <Sign kind={kind} id={id} symbol={symbol} />
  );

/** What an object is linked with, and for who may edit it the way to link and unlink. */
export function LinkList({
  from,
  title,
  items,
  hidden,
  more,
  addKinds,
  quiet = false,
}: {
  from: { kind: LinkKind; id: string };
  title: string;
  items: LinkItem[];
  hidden: number;
  more: boolean;
  /** Empty for who may only read, and where nothing can be linked by hand. */
  addKinds: LinkKind[];
  /**
   * Stands at the end of a page, under a line: absent while empty, until the menu asks; a link is
   * taken off on hover, on a phone in the menu of its row.
   */
  quiet?: boolean;
}) {
  const search = useSend<TargetsAnswer>(searchTargetsAction, lostSearch);
  const change = useSend<LinkAnswer>(changeLinkAction, lost);
  const [typed, setTyped] = useState<string | null>(null);
  const query = typed ?? search.answer?.query ?? "";
  const found = search.answer?.status === "found" ? search.answer : null;
  const refusal = change.answer?.status === "refused" ? change.answer : null;
  const linked = new Set(
    items.filter((it) => it.manual).map((it) => `${it.kind} ${it.id}`),
  );
  const hits = found?.hits.filter(
    (hit) => !linked.has(`${hit.kind} ${hit.id}`),
  );
  const fields = { fromKind: from.kind, fromId: from.id };
  const inScope = useInAddScope();
  const {
    isOpen: isPanelOpen,
    open: openPanel,
    close: closePanel,
    panelRef: panelRef,
    onKeyDown: onPanelKeyDown,
  } = useAddPanel("link", inScope && addKinds.length > 0);
  const [isAsked, setAsked] = useState(false);
  const needed = useFieldError();
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!quiet) return;
    const ask = () => {
      setAsked(true);
      // Once the section is there, and the menu has given the focus back.
      setTimeout(() => {
        const details = section.current?.querySelector("details");
        if (!details) return;
        details.open = true;
        details.querySelector("input[type=search]")!.scrollIntoView({
          block: "center",
        });
        details.querySelector<HTMLInputElement>("input[type=search]")!.focus();
      });
    };
    window.addEventListener(LINK_ASKED, ask);
    return () => window.removeEventListener(LINK_ASKED, ask);
  }, [quiet]);

  const changeForm = (
    intent: "add" | "remove",
    to: { kind: LinkKind; id: string },
    label: string,
  ) => (
    <form {...change.form} data-control={`${intent}-link-${to.id}`}>
      <Hidden fields={{ ...fields, toKind: to.kind, toId: to.id, intent }} />
      {intent === "remove" ? (
        <Button
          type="submit"
          look="quiet"
          icon="close"
          label={label}
          disabled={change.busy}
        />
      ) : (
        <Button type="submit" disabled={change.busy} aria-label={label}>
          Verknüpfen
        </Button>
      )}
    </form>
  );

  const originOf = (item: LinkItem) => (
    <span className="text-muted flex flex-wrap items-center gap-x-2 text-[0.8125rem]">
      {item.manual && <span>von Hand verknüpft</span>}
      {item.named &&
        (item.named.href ? (
          <Link
            href={item.named.href}
            className="min-h-target inline-flex items-center underline"
            aria-label={`${item.title} im Text genannt, zur Stelle`}
          >
            im Text genannt
          </Link>
        ) : (
          <span>im Text genannt</span>
        ))}
    </span>
  );
  const removeForm = (item: LinkItem) => {
    if (!item.manual || addKinds.length === 0) return false;
    const label = `Verknüpfung mit „${item.title}“ lösen`;
    if (!quiet && !inScope) return changeForm("remove", item, label);
    return (
      <RemoveAction
        menuLabel={`Aktionen für die Verknüpfung mit „${item.title}“`}
        itemLabel="Verknüpfung lösen"
      >
        {changeForm("remove", item, label)}
      </RemoveAction>
    );
  };

  const isEmpty = items.length === 0 && hidden === 0;
  if (quiet && !inScope && !isAsked && isEmpty) return null;
  const isAdding = isPanelOpen || search.answer !== null || refusal !== null;
  const searching = (
    <>
      <form
        {...search.form}
        data-control="link-search"
        className="flex flex-wrap items-end gap-2"
      >
        <Hidden fields={{ ...fields, kinds: addKinds.join(",") }} />
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
          <label className="flex min-w-0 flex-col gap-1">
            <span>
              {addKinds.map((kind) => KIND_NAMES[kind]).join(" oder ")} über den
              Titel suchen
            </span>
            <input
              type="search"
              name="query"
              required
              className={controlClass}
              {...needed.control}
              value={query}
              onChange={({ target: { value } }) => {
                setTyped(value);
                change.reset();
              }}
            />
          </label>
          {needed.error}
        </div>
        <Button type="submit" disabled={search.busy}>
          Suchen
        </Button>
      </form>
      {search.answer?.status === "refused" && (
        <Notice tone="error">{search.answer.message}</Notice>
      )}
      {hits?.length === 0 && (
        <Notice>
          {found!.hits.length > 0
            ? "Alle Treffer sind schon verknüpft."
            : "Nichts Passendes gefunden."}
        </Notice>
      )}
      {hits && hits.length > 0 && (
        <ul aria-label="Treffer" className="flex flex-col gap-1">
          {hits.map((hit) => (
            <li key={hit.id} className="flex flex-wrap items-center gap-2">
              <LinkSign {...hit} />
              <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                <ShortId id={hit.shortId} />
                {hit.title}
                <span className="text-muted block text-[0.8125rem]">
                  {KIND_NAMES[hit.kind]} in {hit.place}
                </span>
                {hit.restricted && (
                  <span className="text-notice block text-[0.8125rem]">
                    {RESTRICTED_NOTE}
                  </span>
                )}
              </span>
              {changeForm("add", hit, `„${hit.title}“ verknüpfen`)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
  return (
    <section
      ref={section}
      className={
        inScope
          ? `${sectionClass.replace("flex", "")} group/part ${shownClass(!isEmpty || more || isAdding)}`
          : quiet
            ? `${sectionClass} border-line mt-8! border-t pt-3`
            : sectionClass
      }
      data-links={from.kind}
    >
      {inScope ? (
        <PartHeading
          title={title}
          onAdd={addKinds.length > 0 && !isEmpty ? openPanel : undefined}
        />
      ) : (
        <h3 className={sectionHeading}>{title}</h3>
      )}
      {GROUPS.map(([kind, name]) => {
        const group = items.filter((it) => it.kind === kind);
        if (group.length === 0) return null;
        return (
          <section key={kind} className="flex flex-col gap-1">
            {/* Elsewhere there are pages, and boards that show themselves. */}
            {from.kind === "page" && (
              <h4 className="text-muted text-[0.8125rem]">{name}</h4>
            )}
            <ul className="flex flex-col">
              {group.map((item) =>
                item.board && item.href && showsBoards(from.kind) ? (
                  <li key={item.id} className="group/row py-1">
                    <BoardCard
                      id={item.id}
                      name={item.title}
                      symbol={item.symbol}
                      href={item.href}
                      {...item.board}
                    >
                      {/* By hand is the usual way here. */}
                      {item.named && originOf({ ...item, manual: false })}
                      {removeForm(item)}
                    </BoardCard>
                  </li>
                ) : (
                  <li
                    key={item.id}
                    className="group/row flex flex-wrap items-center gap-2"
                  >
                    <LinkSign {...item} />
                    <span className="min-w-0 flex-1 basis-24 wrap-anywhere">
                      <ShortId copy id={item.shortId} className="me-1.5" />
                      {item.href ? (
                        <Link
                          href={item.href}
                          className="min-h-target inline-flex items-center hover:underline"
                        >
                          {item.title}
                        </Link>
                      ) : (
                        item.title
                      )}
                    </span>
                    {item.status && <Status {...item.status} />}
                    {originOf(item)}
                    {removeForm(item)}
                  </li>
                ),
              )}
            </ul>
          </section>
        );
      })}
      {hidden > 0 && (
        <p>
          {hidden === 1
            ? "1 Verweis ohne Zugriff"
            : `${hidden} Verweise ohne Zugriff`}
        </p>
      )}
      {more && <Notice>Es gibt weitere Verweise.</Notice>}
      {refusal && <Notice tone="error">{refusal.message}</Notice>}
      {addKinds.length > 0 && inScope && (
        <div
          ref={panelRef}
          onKeyDown={onPanelKeyDown}
          className={`${shownClass(isAdding)} flex-col gap-1.5`}
        >
          {searching}
          <CloseAdd onClose={closePanel} />
        </div>
      )}
      {addKinds.length > 0 && !inScope && (
        <Disclosure
          reveal={search.answer !== null}
          summaryClass={`${buttonClass("quiet")} -ml-3`}
          chevron={false}
          summary={
            <>
              <Icon name="plus" />
              Verknüpfen
            </>
          }
        >
          {searching}
        </Disclosure>
      )}
    </section>
  );
}
