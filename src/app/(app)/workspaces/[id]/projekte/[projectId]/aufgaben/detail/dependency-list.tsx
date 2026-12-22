"use client";

import Link from "next/link";
import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import type { DependentTask, HiddenDependencies } from "@/lib/tasks";
import type { CommentTarget } from "../comment-actions";
import {
  changeDependencyAction,
  searchTasksAction,
  type ChangeAnswer,
  type Direction,
  type SearchAnswer,
  type SearchHit,
} from "../dependency-actions";

export type Dependency = DependentTask & {
  href: string | null;
  removable: boolean;
};

const NO_ANSWER =
  "Keine Antwort vom Server. Prüfe die Verbindung und versuche es erneut.";
const TITLE: Record<Direction, string> = {
  blockedBy: "Wartet auf",
  blocks: "Blockiert",
};

/**
 * A server action for forms that keeps what was entered when no answer comes. Without JavaScript
 * the form is sent as it is.
 */
function useSend<Answer>(
  send: (previous: Answer | null, form: FormData) => Promise<Answer>,
  unanswered: (form: FormData) => Answer,
) {
  const [posted, action] = useActionState(send, null);
  const [answered, setAnswered] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  return {
    answer: answered ?? posted,
    busy,
    reset: () => setAnswered(null),
    form: {
      action,
      onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setAnswered(null);
        startTransition(async () => {
          const next = await send(null, form).catch(() => unanswered(form));
          setAnswered(next);
          setBusy(false);
        });
      },
    },
  };
}

function Hidden({ fields }: { fields: Record<string, string> }) {
  return Object.entries(fields).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

const lost = (form: FormData) => ({
  status: "refused" as const,
  query: String(form.get("query") ?? ""),
  message: NO_ANSWER,
});

export function DependencyList({
  target,
  blocked,
  blockedBy,
  blocks,
  hidden,
  canEdit,
}: {
  target: CommentTarget;
  blocked: boolean;
  blockedBy: Dependency[];
  blocks: Dependency[];
  hidden: HiddenDependencies;
  canEdit: boolean;
}) {
  const search = useSend<SearchAnswer>(searchTasksAction, lost);
  const change = useSend<ChangeAnswer>(changeDependencyAction, lost);
  const refusal = change.answer?.status === "refused" ? change.answer : null;
  const [typed, setTyped] = useState<string | null>(null);
  // Without JavaScript the page is new after each form, so the text comes back with the answer.
  const query = typed ?? search.answer?.query ?? refusal?.query ?? "";
  const found = search.answer?.status === "found" ? search.answer : null;

  const changeForm = (
    intent: "add" | "remove",
    direction: Direction,
    other: DependentTask,
    label: string,
    name: string,
  ) => (
    <form {...change.form} data-control={`${intent}-${direction}-${other.id}`}>
      <Hidden
        fields={{ ...target, otherId: other.id, direction, intent, query }}
      />
      <Button type="submit" disabled={change.busy} aria-label={name}>
        {label}
      </Button>
    </form>
  );

  const list = (direction: Direction, tasks: Dependency[]) =>
    tasks.length + hidden[direction] > 0 && (
      <section className="flex flex-col gap-1">
        <h4 className="text-muted">{TITLE[direction]}</h4>
        <ul className="flex flex-col gap-1">
          {tasks.map((other) => (
            <li key={other.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 basis-40 break-words">
                {other.href ? (
                  <Link
                    href={other.href}
                    className="min-h-target inline-flex items-center underline"
                  >
                    {other.title}
                  </Link>
                ) : (
                  other.title
                )}
                {other.statusCategory === "open" ? "" : " (abgeschlossen)"}
              </span>
              {other.removable &&
                changeForm(
                  "remove",
                  direction,
                  other,
                  "Entfernen",
                  `${TITLE[direction]} „${other.title}“ entfernen`,
                )}
            </li>
          ))}
          {hidden[direction] > 0 && (
            <li>
              {hidden[direction] === 1
                ? "1 Aufgabe ohne Zugriff"
                : `${hidden[direction]} Aufgaben ohne Zugriff`}
            </li>
          )}
        </ul>
      </section>
    );

  const hit = (other: SearchHit) => (
    <li key={other.id} className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 basis-40 break-words">
        {other.title}
        {other.statusCategory === "open" ? "" : " (abgeschlossen)"}
      </span>
      {!blockedBy.some(({ id }) => id === other.id) &&
        changeForm(
          "add",
          "blockedBy",
          other,
          "Wartet auf",
          `Wartet auf „${other.title}“`,
        )}
      {other.editable &&
        !blocks.some(({ id }) => id === other.id) &&
        changeForm(
          "add",
          "blocks",
          other,
          "Blockiert",
          `Blockiert „${other.title}“`,
        )}
    </li>
  );

  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className="text-lg font-semibold">Abhängigkeiten</h3>
      {blocked && <p className="font-medium">Blockiert</p>}
      {list("blockedBy", blockedBy)}
      {list("blocks", blocks)}
      {refusal && <Notice tone="error">{refusal.message}</Notice>}
      {canEdit && (
        <>
          <form
            {...search.form}
            data-control="dependency-search"
            className="flex flex-wrap items-end gap-2"
          >
            <Hidden fields={target} />
            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
              <span>Aufgabe über den Titel suchen</span>
              <input
                type="search"
                name="query"
                required
                className={controlClass}
                value={query}
                onChange={({ target: { value } }) => {
                  setTyped(value);
                  change.reset();
                }}
              />
            </label>
            <Button type="submit" disabled={search.busy}>
              Suchen
            </Button>
          </form>
          {search.answer?.status === "refused" && (
            <Notice tone="error">{search.answer.message}</Notice>
          )}
          {found && found.hits.length === 0 && (
            <Notice>Keine passende Aufgabe in diesem Projekt.</Notice>
          )}
          {found && found.hits.length > 0 && (
            <ul aria-label="Treffer" className="flex flex-col gap-1">
              {found.hits.map(hit)}
            </ul>
          )}
          {found?.more && (
            <Notice>Es gibt weitere Treffer. Gib mehr vom Titel ein.</Notice>
          )}
        </>
      )}
    </section>
  );
}
