"use client";

import { useEffect, useId, useRef, useState } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import type { TemplateCursor } from "@/lib/templates";
import type { TemplateKind } from "@/lib/templates/rules";
import { Button } from "../button";
import { NO_ANSWER } from "../button-run";
import { Field, Notice } from "../form";
import { Icon } from "../icons";
import { PageBodyView } from "../page-content";
import { PlacePicker } from "../place-picker";
import { Sheet } from "../sheet";
import {
  listTemplatesAction,
  previewTemplateAction,
  type TemplateCard,
  type TemplatePreview,
} from "./actions";
import { TEMPLATE_WORDS } from "./words";

const SEARCH_DELAY_MS = 200;
const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

type Places = Parameters<typeof PlacePicker>[0]["places"];
type Found = {
  search: string;
  items: TemplateCard[];
  next: TemplateCursor | null;
};

/** The subpages of the preview, each under its parent. */
function Outline({
  parts,
  parentId,
}: {
  parts: TemplatePreview["outline"];
  parentId: string;
}) {
  const below = parts.filter((part) => part.parentId === parentId);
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
  onUse,
  onClose,
}: {
  workspaceId: string;
  kind: TemplateKind;
  title?: string;
  confirm?: string;
  /** To choose where the new one goes. */
  places?: Places;
  onUse: (templateId: string, placeId: string) => Promise<string | null>;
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
    const message = await onUse(chosen.id, placeId);
    setBusy(false);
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
            <Button
              ref={back}
              onClick={() => {
                setChosen(undefined);
                setError(undefined);
              }}
            >
              Zurück
            </Button>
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
          {!preview ? (
            !error && <p role="status">Wird geladen…</p>
          ) : (
            <section
              aria-label="Vorschau"
              className="border-line rounded-box flex flex-col gap-3 border p-3"
            >
              {preview.page ? (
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
              {preview.outline.length > 1 && top && (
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
                      item.description ? `${hintId}-${item.id}-d` : undefined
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
