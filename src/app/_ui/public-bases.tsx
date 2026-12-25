"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type {
  PagePublicBase,
  PublicBaseStand,
  PublicBaseUse,
} from "@/lib/shares";
import type { BaseFieldType } from "@/lib/fields/value";
import { Button } from "./button";
import { BASE_FIELD_TYPE_LABELS } from "./field-type-labels";
import { Notice } from "./form";
import { Icon } from "./icons";
import { PRESENTATION } from "./presentations";
import {
  endPublicBaseAction,
  loadPageBasesAction,
  previewPublicBaseAction,
  publishBaseAction,
  type PublicBaseAnswer,
  type ShownPreview,
} from "./public-base-actions";

export const STAND_LABELS: Record<PublicBaseStand, string> = {
  private: "Nicht öffentlich",
  public: "Öffentlich",
  differs: "Öffentlich, weicht von der Ansicht ab",
  withheld: "Freigegeben, zeigt gerade nichts",
};
const EXPLAINED: Partial<Record<PublicBaseStand, string>> = {
  differs:
    "Öffentlich bleibt, was bestätigt wurde. Erneuere die Freigabe, damit die Ansicht gilt, wie sie jetzt ist.",
  withheld:
    "Die Einträge werden vorbereitet, oder ein Feld, nach dem die Ansicht filtert oder sortiert, ist nicht mehr dasselbe. Bleibt es dabei, bringe zuerst die Ansicht in Ordnung und erneuere dann die Freigabe.",
};

const ROW =
  "border-line flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-b-0";
const list = (names: string[]) => names.join(", ");
const typed = ({ name, type }: { name: string; type: BaseFieldType }) =>
  `${name} (${BASE_FIELD_TYPE_LABELS[type]})`;
const counted = (count: number) =>
  count === 1 ? "1 Eintrag" : `${count.toLocaleString("de-DE")} Einträge`;

const keyOf = ({ link, baseId, viewId, grantId }: PagePublicBase) =>
  [link?.id ?? grantId, baseId, viewId].join(" ");
const offline = (): PublicBaseAnswer => ({
  status: "refused",
  message: NO_ANSWER,
});

/**
 * The bases of a public page and whether everybody reads them, for who manages the page or the base. Nothing is
 * shown to anybody before it was told here what that is.
 */
export function PublicBases({
  pageId,
  block,
  onChange,
}: {
  pageId: string;
  /** Only this one. */
  block?: { baseId: string; viewId?: string };
  onChange?: () => void;
}) {
  const id = useId();
  const [items, setItems] = useState<PagePublicBase[] | null>();
  const [asked, setAsked] = useState<{ key: string } & ShownPreview>();
  const [message, setMessage] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const box = useRef<HTMLElement>(null);
  /** Takes the focus once it is there: what was used is gone. */
  const focus = useRef<string>(null);
  useEffect(() => {
    const next =
      focus.current && box.current?.querySelector<HTMLElement>(focus.current);
    if (!next) return;
    focus.current = null;
    next.focus();
  }, [isBusy, asked]);

  const load = useCallback(
    () =>
      loadPageBasesAction(pageId)
        .catch(() => null)
        .then((found) => {
          setItems(found);
          if (!found) {
            setMessage("Der Stand der Bases ist gerade nicht bekannt.");
          }
        }),
    [pageId],
  );
  useEffect(() => void load(), [load]);

  async function run(
    item: PagePublicBase,
    work: () => Promise<PublicBaseAnswer>,
  ) {
    if (isBusy) return;
    setBusy(true);
    setMessage(undefined);
    const answer = await work().catch(offline);
    if (answer.status === "preview") {
      setAsked({ key: keyOf(item), ...answer.preview });
      setMessage(answer.note);
      // Not on the button: another press of the same key would confirm what nobody has read.
      focus.current = "[data-question]";
    } else {
      await load();
      onChange?.();
      setAsked(undefined);
      if (answer.status === "refused") setMessage(answer.message);
      focus.current =
        answer.status === "refused" ? "[data-message]" : "[data-row] button";
    }
    setBusy(false);
  }
  const targetOf = ({ link, baseId, viewId }: PagePublicBase) => ({
    pageId,
    shareId: link!.id,
    baseId,
    viewId,
  });

  const shown = items?.filter(
    ({ baseId, viewId }) =>
      !block ||
      (baseId === block.baseId.toLowerCase() &&
        viewId === (block.viewId?.toLowerCase() ?? null)),
  );
  const hasLinks = new Set(shown?.map(({ link }) => link?.id)).size > 1;
  if (!block && !message && !shown?.length) return null;
  return (
    <section
      ref={box}
      aria-labelledby={block ? undefined : id}
      aria-busy={isBusy}
      className="flex min-w-0 flex-col gap-1 text-sm"
    >
      {!block && (
        <h4 id={id} className="font-semibold">
          Bases auf dieser Seite
        </h4>
      )}
      <div data-message tabIndex={-1} className="empty:hidden">
        {message && <Notice tone={asked ? "info" : "error"}>{message}</Notice>}
      </div>
      {items === undefined && <p role="status">Wird geladen…</p>}
      {block && shown?.length === 0 && (
        <p className="text-muted">
          Diese Seite ist nicht mehr öffentlich, oder der Baustein ist noch
          nicht gespeichert.
        </p>
      )}
      <ul className="flex flex-col">
        {shown?.map((item) => {
          const key = keyOf(item);
          const { name, table, link, stand, grantId, canPublish } = item;
          return (
            <li key={key} data-row className={ROW}>
              <Icon name={stand === "private" ? "lock" : "globe"} />
              <span className="flex min-w-0 flex-1 basis-40 flex-col">
                <span className="font-semibold wrap-anywhere">
                  {name === null
                    ? "Eine Base, die du nicht siehst"
                    : [name, table].filter(Boolean).join(" · ")}
                </span>
                <span className="text-muted wrap-anywhere">
                  {STAND_LABELS[stand]}
                  {hasLinks && link && `, über den Link zu „${link.title}“`}
                </span>
                {EXPLAINED[stand] && (
                  <span className="text-muted">{EXPLAINED[stand]}</span>
                )}
                {!canPublish && stand === "private" && (
                  <span className="text-muted">
                    Öffentlich zeigen kann sie, wer auch die Base verwaltet.
                  </span>
                )}
              </span>
              {asked?.key !== key && (
                <span className="flex flex-wrap gap-2">
                  {canPublish && link && stand !== "public" && (
                    <Button
                      disabled={isBusy}
                      onClick={() =>
                        void run(item, () =>
                          previewPublicBaseAction(targetOf(item)),
                        )
                      }
                    >
                      {stand === "private"
                        ? "Öffentlich zeigen"
                        : "Freigabe erneuern"}
                      <span className="sr-only">: {name}</span>
                    </Button>
                  )}
                  {grantId && (
                    <Button
                      look="danger"
                      disabled={isBusy}
                      onClick={() =>
                        void run(item, () => endPublicBaseAction(grantId))
                      }
                    >
                      Nicht mehr zeigen
                      <span className="sr-only">: {name}</span>
                    </Button>
                  )}
                </span>
              )}
              {asked?.key === key && (
                <Question
                  asked={asked}
                  isBusy={isBusy}
                  onCancel={() => {
                    focus.current = "[data-row] button";
                    setMessage(undefined);
                    setAsked(undefined);
                  }}
                  onConfirm={() =>
                    void run(item, () =>
                      publishBaseAction(targetOf(item), asked.seen),
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What everybody could read then, and what not. */
function Question({
  asked,
  isBusy,
  onCancel,
  onConfirm,
}: {
  asked: ShownPreview;
  isBusy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id = useId();
  const { link, fields, excluded, used, group, hiddenGroup, entries } = asked;
  const facts: [string, string][] = [
    [
      "Seite",
      `„${asked.page}“, über den Link zu ${link.kind === "page" ? "der Seite" : "dem Teamspace"} „${link.title}“`,
    ],
    ["Base", asked.base],
    ["Tabelle", `${asked.table}, als ${PRESENTATION[asked.presentation].name}`],
    ["Auswahl", asked.filter || "Alle Einträge der Tabelle, ohne Filter"],
    ["Öffentliche Felder", list(fields.map(typed))],
    ...(group ? [["Gruppen", typed(group)] as [string, string]] : []),
    [
      "Einträge",
      entries === null
        ? "Anzahl gerade nicht bekannt"
        : `${counted(entries)}, höchstens 500 werden gezeigt`,
    ],
    [
      "Suchmaschinen",
      link.searchable
        ? "Dürfen die Seite mit diesen Einträgen aufnehmen"
        : "Sind gebeten, die Seite nicht aufzunehmen",
    ],
  ];
  const points = [
    "Jeder mit dem Link liest das auch ohne Konto. Spätere Einträge, die zu dieser Ansicht passen, werden ebenfalls öffentlich.",
    ...(fields.some(({ type }) => type === "email")
      ? ["Darunter sind E-Mail-Adressen."]
      : []),
    ...excluded.map((field) =>
      field.reads === undefined
        ? `${typed(field)} bleibt verborgen: Felder dieser Art sind nie öffentlich.`
        : `${typed(field)} bleibt verborgen: Die Formel nutzt „${field.reads}“, das hier nicht öffentlich ist.`,
    ),
    ...(hiddenGroup
      ? [`Gruppen nach ${typed(hiddenGroup)} bleiben verborgen.`]
      : []),
    ...used.map(
      (field) =>
        `${typed(field)} bleibt verborgen, bestimmt aber ${field.for.includes("filter") ? "mit, welche Einträge erscheinen" : "die Reihenfolge"}.`,
    ),
    ...(asked.hiddenCount > 0
      ? [
          asked.hiddenCount === 1
            ? "1 weiteres Feld der Tabelle zeigt die Ansicht nicht. Es bleibt verborgen."
            : `${asked.hiddenCount} weitere Felder der Tabelle zeigt die Ansicht nicht. Sie bleiben verborgen.`,
        ]
      : []),
    "Beschreibungen, Kommentare und Namen von Personen bleiben verborgen. Ändert jemand die Ansicht, bleibt öffentlich, was du jetzt bestätigst.",
  ];
  return (
    <div
      role="group"
      aria-labelledby={id}
      aria-describedby={`${id}-points`}
      data-question
      tabIndex={-1}
      className="bg-notice-soft rounded-box flex w-full min-w-0 flex-col gap-3 p-4"
    >
      <p id={id} className="font-semibold">
        {asked.isRenewal
          ? "Freigabe mit diesem Stand erneuern?"
          : "Für alle im Internet lesbar machen?"}
      </p>
      <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted">{name}</dt>
            <dd className="wrap-anywhere max-sm:mb-1.5">{value}</dd>
          </div>
        ))}
      </dl>
      <ul
        id={`${id}-points`}
        className="flex list-disc flex-col gap-1.5 pl-5 wrap-anywhere"
      >
        {points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel}>Abbrechen</Button>
        <Button look="primary" aria-busy={isBusy} onClick={onConfirm}>
          {asked.isRenewal ? "Freigabe erneuern" : "Öffentlich zeigen"}
        </Button>
      </div>
    </div>
  );
}

/** Where a base is public, at the base itself: who changes it changes what everybody reads. */
export function PublicBaseUses({ uses }: { uses: PublicBaseUse[] }) {
  const id = useId();
  const [message, setMessage] = useState<string>();
  const [ending, setEnding] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3
        ref={heading}
        id={id}
        tabIndex={-1}
        className="text-[0.9375rem] font-semibold"
      >
        Öffentlich ohne Konto lesbar
      </h3>
      <p className="text-muted">
        Was du an diesen Tabellen änderst, lesen dort alle im Internet.
      </p>
      {message && <Notice tone="error">{message}</Notice>}
      <ul className="flex flex-col">
        {uses.map(({ grantId, page, table }) => (
          <li key={grantId} className={ROW}>
            <Icon name="globe" />
            <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
              {table} auf{" "}
              {page ? `„${page.title}“` : "einer Seite, die du nicht siehst"}
            </span>
            <Button
              look="danger"
              disabled={ending !== undefined}
              onClick={async () => {
                setEnding(grantId);
                const answer =
                  await endPublicBaseAction(grantId).catch(offline);
                setEnding(undefined);
                setMessage(
                  answer.status === "refused" ? answer.message : undefined,
                );
                heading.current?.focus();
              }}
            >
              Nicht mehr zeigen
              <span className="sr-only">
                : {table} auf {page?.title ?? "einer verborgenen Seite"}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
