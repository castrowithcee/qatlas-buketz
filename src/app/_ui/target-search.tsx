"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FoundKind, TargetHit } from "@/lib/links/targets";
import { Button } from "./button";
import { Field } from "./form";
import { RESTRICTED_NOTE } from "./link-targets";
import { ShortId } from "./short-id";
import { Sign } from "./symbol";

type Hit = Pick<TargetHit<FoundKind>, "id" | "title"> &
  /** Without them a hit is its title alone. */
  Partial<Pick<TargetHit<FoundKind>, "symbol" | "place" | "shortId">> & {
    kind?: FoundKind | "app";
    restricted?: boolean;
  };

const SEARCH_DELAY_MS = 150;

/** Finds one object by its name and hands it over. In a sheet, whose first focus it takes. */
export function TargetSearch<T extends Hit>({
  one,
  many,
  none,
  maxLength,
  find,
  onChoose,
  children,
}: {
  /** What is looked for, such as "Board" and "Boards". */
  one: string;
  many: string;
  /** What is said when nothing is found, for a text and without one. */
  none: { found: string; yet: string };
  maxLength: number;
  /** Without a text what changed last. Null when the answer does not count any more. */
  find: (text: string) => Promise<T[] | null>;
  onChoose: (hit: T) => void;
  /** Between the field and the hits, with what was typed. */
  children?: (wanted: string) => ReactNode;
}) {
  const [text, setText] = useState("");
  /** Null: the search failed. */
  const [found, setFound] = useState<{ text: string; hits: T[] | null }>();
  const wanted = text.trim();
  const latest = useRef(find);
  useEffect(() => {
    latest.current = find;
  });
  useEffect(() => {
    // An answer to an earlier text is dropped.
    let isStale = false;
    const answer = (hits: T[] | null) => {
      if (!isStale) setFound({ text: wanted, hits });
    };
    const timer = setTimeout(
      () => {
        latest.current(wanted).then(answer, () => answer(null));
      },
      wanted ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const hits = found?.hits ?? [];
  const isAnswered = found?.text === wanted;
  const said = !isAnswered
    ? `${many} werden geladen.`
    : !found.hits
      ? `Die ${many} konnten nicht geladen werden.`
      : hits.length === 0
        ? wanted
          ? none.found
          : none.yet
        : hits.length === 1
          ? `1 ${one}`
          : `${hits.length} ${many}`;

  return (
    <div className="flex min-h-[60dvh] flex-col gap-3">
      <div
        role="search"
        onKeyDown={(event) => {
          const [first] = hits;
          const isEnter =
            event.key === "Enter" && !event.nativeEvent.isComposing;
          if (!isEnter) return;
          event.preventDefault();
          event.stopPropagation();
          if (wanted && isAnswered && first) onChoose(first);
        }}
      >
        <Field
          label={`${one} suchen`}
          data-autofocus
          autoFocus
          type="search"
          autoComplete="off"
          enterKeyHint="go"
          maxLength={maxLength}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {children?.(wanted)}
      <p
        role="status"
        className={
          isAnswered && hits.length > 0 ? "sr-only" : "text-muted text-sm"
        }
      >
        {said}
      </p>
      {hits.length > 0 && (
        <ul aria-label={many} className="flex flex-col">
          {hits.map((hit) => (
            <li key={hit.id}>
              <Button
                look="quiet"
                className="text-fg w-full !justify-start text-start wrap-anywhere"
                onClick={() => onChoose(hit)}
              >
                {hit.kind && hit.kind !== "task" && (
                  <Sign
                    kind={hit.kind}
                    id={hit.id}
                    symbol={hit.symbol ?? null}
                  />
                )}
                <span className="min-w-0">
                  <ShortId id={hit.shortId} />
                  {hit.title}
                  {/* A base is a place itself. */}
                  {hit.kind !== "base" && hit.place && (
                    <span className="text-muted block text-[0.8125rem]">
                      {hit.place}
                    </span>
                  )}
                  {hit.restricted && (
                    <span className="text-notice block text-[0.8125rem]">
                      {RESTRICTED_NOTE}
                    </span>
                  )}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
