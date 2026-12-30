"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import type { TemplateCursor } from "@/lib/templates";
import { isPlaceTemplate, type TemplateKind } from "@/lib/templates/rules";
import { Button } from "../button";
import { NO_ANSWER } from "../button-run";
import { Chip } from "../chip";
import { Field, Notice } from "../form";
import { Icon } from "../icons";
import { PageBodyView } from "../page-content";
import { PlacePicker } from "../place-picker";
import { Sheet } from "../sheet";
import {
  listTemplatesAction,
  previewTemplateAction,
  templateTasksAction,
  type TemplateCard,
  type TemplatePreview,
} from "./actions";
import { BaseContents } from "./base-contents";
import { TEMPLATE_WORDS } from "./words";

const SEARCH_DELAY_MS = 200;
const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

type Places = Parameters<typeof PlacePicker>[0]["places"];
type Found = {
  search: string;
  items: TemplateCard[];
  next: TemplateCursor | null;
};

/** What the one who uses a template may need while it makes the new thing. */
export type TemplateRun = {
  name: string;
  /** Aborted when the window closes. */
  signal: AbortSignal;
  /** The worker makes it, so the window may be closed. */
  onWaiting: () => void;
};

/** The pages of the preview, each under its parent. */
function Outline({
  parts,
  parentId,
}: {
  parts: TemplatePreview["outline"];
  parentId: string | null;
}) {
  const below = parts.filter(
    (part) => part.kind === "page" && part.parentId === parentId,
  );
  if (below.length === 0) return null;
  return (
    <ul className="list-disc pl-5">
      {below.map(({ id, title }) => (
        <li key={id} className="wrap-anywhere">
          {title}
          <Outline parts={parts} parentId={id} />
        </li>
      ))}
    </ul>
  );
}

/** What is in a project or teamspace of the template. */
function PlaceContents({
  templateId,
  preview,
  onError,
}: {
  templateId: string;
  preview: TemplatePreview;
  onError: (message: string) => void;
}) {
  const [tasks, setTasks] = useState(preview.tasks);
  const boards = preview.outline.filter(({ kind }) => kind === "board");

  async function more() {
    if (!tasks?.next) return;
    const answer = await templateTasksAction(templateId, tasks.next).catch(
      lost,
    );
    if (answer.status === "refused") return onError(answer.message);
    setTasks({
      count: tasks.count,
      items: [...tasks.items, ...answer.items],
      next: answer.next,
    });
  }

  return (
    <>
      {!!tasks?.count && (
        <div className="flex flex-col items-start gap-1">
          <h3 className="font-semibold">
            {tasks.count.toLocaleString("de-DE")}{" "}
            {tasks.count === 1 ? "Aufgabe" : "Aufgaben"}
          </h3>
          <ul aria-label="Aufgaben" className="list-disc pl-5">
            {tasks.items.map(({ id, parentId, title }) => (
              <li
                key={id}
                className={`wrap-anywhere ${parentId ? "ml-4" : ""}`}
              >
                {title}
              </li>
            ))}
          </ul>
          {tasks.next !== null && (
            <Button look="quiet" onClick={() => void more()}>
              Weitere Aufgaben laden
            </Button>
          )}
        </div>
      )}
      {preview.outline.some(({ kind }) => kind === "page") && (
        <div>
          <h3 className="font-semibold">Seiten</h3>
          <Outline parts={preview.outline} parentId={null} />
        </div>
      )}
      {boards.length > 0 && (
        <div>
          <h3 className="font-semibold">Boards</h3>
          <ul className="list-disc pl-5">
            {boards.map(({ id, title }) => (
              <li key={id} className="wrap-anywhere">
                {title}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!tasks?.count && preview.outline.length === 0 && (
        <p className="text-muted">
          Ohne Aufgaben, Seiten und Boards, nur die Einrichtung.
        </p>
      )}
    </>
  );
}

/**
 * Chooses a template of one kind, shows what is in it and hands it to `onUse`, which says why
 * nothing came of it.
 */
export function TemplatePicker({
  workspaceId,
  kind,
  title = TEMPLATE_WORDS[kind].make,
  confirm = "Anlegen",
  places,
  options,
  onUse,
  onClose,
}: {
  workspaceId: string;
  kind: TemplateKind;
  title?: string;
  confirm?: string;
  /** To choose where the new one goes. */
  places?: Places;
  /** More to choose about the new one, beside its preview. */
  options?: ReactNode;
  onUse: (
    templateId: string,
    placeId: string,
    run: TemplateRun,
  ) => Promise<string | null>;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<Found>();
  const [chosen, setChosen] = useState<TemplateCard>();
  const [preview, setPreview] = useState<TemplatePreview>();
  const [placeId, setPlaceId] = useState(
    places?.length === 1 ? places[0]!.id : "",
  );
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const closing = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    closing.current = controller;
    return () => controller.abort();
  }, []);
  /** The card that gets the focus back. */
  const lastId = useRef<string>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [searchable, setSearchable] = useState(false);
  const wanted = search.trim();
  const hintId = useId();

  useEffect(() => {
    let isStale = false;
    const timer = setTimeout(
      () => {
        void listTemplatesAction(workspaceId, kind, wanted, null)
          .catch(lost)
          .then((answer) => {
            if (isStale) return;
            if (answer.status === "refused") return setError(answer.message);
            setFound({ search: wanted, ...answer });
          });
      },
      wanted ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [workspaceId, kind, wanted]);

  // Once there is a second part of the list, the search stays.
  if (found?.next && !searchable) setSearchable(true);

  useEffect(() => {
    if (chosen) back.current?.focus();
    else if (lastId.current) {
      list.current
        ?.querySelector<HTMLElement>(`[data-template="${lastId.current}"]`)
        ?.focus();
    }
  }, [chosen]);

  async function open(template: TemplateCard) {
    lastId.current = template.id;
    setError(undefined);
    setPreview(undefined);
    setChosen(template);
    const answer = await previewTemplateAction(template.id).catch(lost);
    // Another one may have been chosen meanwhile.
    if (lastId.current !== template.id) return;
    if (answer.status === "refused") setError(answer.message);
    else setPreview(answer);
  }

  async function more() {
    if (!found?.next) return;
    const answer = await listTemplatesAction(
      workspaceId,
      kind,
      found.search,
      found.next,
    ).catch(lost);
    if (answer.status === "refused") return setError(answer.message);
    setFound((now) =>
      now?.search === found.search
        ? {
            search: now.search,
            items: [...now.items, ...answer.items],
            next: answer.next,
          }
        : now,
    );
  }

  async function use() {
    if (!chosen || busy) return;
    if (places && !placeId) return setError("Wähle zuerst einen Ort.");
    setBusy(true);
    setError(undefined);
    const message = await onUse(chosen.id, placeId, {
      name: chosen.name,
      signal: closing.current!.signal,
      onWaiting: () => setWaiting(true),
    });
    setBusy(false);
    setWaiting(false);
    if (message) setError(message);
  }

  const top = preview?.outline[0];
  return (
    <Sheet
      title={chosen ? chosen.name : title}
      wide
      full
      onClose={onClose}
      footer={
        chosen ? (
          <>
            {waiting ? (
              <Button onClick={onClose}>Schließen</Button>
            ) : (
              <Button
                ref={back}
                onClick={() => {
                  setChosen(undefined);
                  setError(undefined);
                }}
              >
                Zurück
              </Button>
            )}
            <Button
              look="primary"
              aria-busy={busy}
              disabled={!preview}
              onClick={() => void use()}
            >
              {busy ? "Wird angelegt…" : confirm}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Abbrechen</Button>
        )
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <p role="status" className={waiting ? "text-sm" : "sr-only"}>
        {waiting
          ? "Wird angelegt. Das dauert einen Moment. Du darfst das Fenster schließen, die Arbeit läuft weiter."
          : ""}
      </p>
      {chosen ? (
        <div className="flex flex-col gap-3 text-sm">
          {chosen.description && (
            <p className="text-muted wrap-anywhere">{chosen.description}</p>
          )}
          {places && (
            <PlacePicker
              label="Ort"
              name="place"
              empty="Ort wählen"
              places={places}
              value={placeId}
              onChange={(id) => {
                setPlaceId(id);
                setError(undefined);
              }}
            />
          )}
          {options}
          {!preview ? (
            !error && <p role="status">Wird geladen…</p>
          ) : (
            <section
              aria-label="Vorschau"
              className="border-line rounded-box flex flex-col gap-3 border p-3"
            >
              {preview.base ? (
                <BaseContents base={preview.base} />
              ) : isPlaceTemplate(kind) ? (
                <PlaceContents
                  templateId={chosen.id}
                  preview={preview}
                  onError={setError}
                />
              ) : preview.page ? (
                <PageBodyView
                  body={{ status: "ok", ...preview.page }}
                  hasOutline
                />
              ) : (
                top && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`${API_V1_PREFIX}templates/${chosen.id}/parts/${top.id}/svg?v=${chosen.version}`}
                    alt={`Bild des Boards ${chosen.name}`}
                    className="board-picture max-h-[50dvh] w-full object-contain"
                  />
                )
              )}
              {!isPlaceTemplate(kind) && preview.outline.length > 1 && top && (
                <div>
                  <h3 className="font-semibold">Unterseiten</h3>
                  <Outline parts={preview.outline} parentId={top.id} />
                </div>
              )}
            </section>
          )}
        </div>
      ) : (
        <div ref={list} className="flex flex-col gap-3">
          {searchable && (
            <div role="search">
              <Field
                label="Vorlage suchen"
                type="search"
                autoComplete="off"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          )}
          {!found ? (
            !error && <p role="status">Wird geladen…</p>
          ) : found.items.length === 0 ? (
            <p role="status" className="text-muted text-sm">
              {found.search
                ? "Keine Vorlage passt zur Suche."
                : `Noch keine Vorlage. ${TEMPLATE_WORDS[kind].howTo}`}
            </p>
          ) : (
            <ul
              aria-label="Vorlagen"
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] gap-2.5"
            >
              {found.items.map((item) => (
                <li key={item.id} className="flex">
                  <button
                    type="button"
                    data-template={item.id}
                    aria-labelledby={`${hintId}-${item.id}`}
                    aria-describedby={
                      [
                        ...(item.description ? [`${hintId}-${item.id}-d`] : []),
                        ...(item.builtIn ? [] : [`${hintId}-${item.id}-o`]),
                      ].join(" ") || undefined
                    }
                    onClick={() => void open(item)}
                    className="border-line hover:bg-hover hover:border-control rounded-content flex min-h-[92px] w-full items-start gap-2.5 border px-3.5 py-3 text-start"
                  >
                    <Icon
                      name="template"
                      className="text-accent mt-0.5 size-4.5"
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <b
                        id={`${hintId}-${item.id}`}
                        className="text-sm wrap-anywhere"
                      >
                        {item.name}
                      </b>
                      {item.description && (
                        <small
                          id={`${hintId}-${item.id}-d`}
                          className="text-muted text-[0.8125rem] wrap-anywhere"
                        >
                          {item.description}
                        </small>
                      )}
                      {!item.builtIn && (
                        <span id={`${hintId}-${item.id}-o`}>
                          <Chip>Eigene</Chip>
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {found?.next && (
            <Button look="quiet" onClick={() => void more()}>
              Weitere Vorlagen laden
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}
