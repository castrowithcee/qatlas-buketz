"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Check } from "@/app/_ui/choice";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { executeAction } from "../actions";

export type PreviewRow = {
  /** Id in the source. */
  id: string;
  title: string;
  /** Differs from the task that is there, so that it can be overwritten. */
  different: boolean;
  children: ReactNode;
};

type Props = {
  workspaceId: string;
  projectId: string;
  importId: string;
  version: number;
  /** The address of this page without filter and page. */
  path: string;
};

function useExecution(path: string) {
  const [state, action, pending] = useActionState(executeAction, null);
  return {
    action,
    pending,
    // Sent by hand: React resets a form after its action, the chosen tasks included.
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const { submitter } = event.nativeEvent as SubmitEvent;
      const data = new FormData(event.currentTarget, submitter);
      startTransition(() => action(data));
    },
    notice: state && (
      <>
        <Notice tone={state.tone}>{state.message}</Notice>
        <a
          href={path}
          className="min-h-target flex items-center self-start text-sm underline"
        >
          Seite neu laden
        </a>
      </>
    ),
  };
}

const Hidden = ({ workspaceId, projectId, importId, version }: Props) => (
  <>
    <input type="hidden" name="workspaceId" value={workspaceId} />
    <input type="hidden" name="projectId" value={projectId} />
    <input type="hidden" name="importId" value={importId} />
    <input type="hidden" name="version" value={version} />
  </>
);

/** The preview with the choice of what to overwrite, kept while paging and filtering. */
export function ExecuteForm({
  rows,
  canManage,
  different,
  children,
  ...props
}: Props & {
  rows: PreviewRow[];
  canManage: boolean;
  /** Tasks that differ, in the whole preview. */
  different: number;
  /** Below the list, for paging. */
  children?: ReactNode;
}) {
  const { action, pending, onSubmit, notice } = useExecution(props.path);
  const [choice, setChoice] = useState({
    version: props.version,
    ids: new Set<string>(),
    all: false,
    dropped: false,
  });
  // Another version is another preview: what was chosen before means nothing there.
  if (choice.version !== props.version) {
    setChoice({
      version: props.version,
      ids: new Set(),
      all: false,
      dropped: choice.all || choice.ids.size > 0,
    });
  }
  const { ids, all } = choice;
  const onPage = new Set(rows.map((row) => row.id));
  const count = all ? different : ids.size;
  const toggle = (id: string, checked: boolean) =>
    setChoice((current) => {
      const next = new Set(current.ids);
      if (checked) next.add(id);
      else next.delete(id);
      return { ...current, ids: next, dropped: false };
    });

  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-3">
      <Hidden {...props} />
      {!all &&
        [...ids]
          .filter((id) => !onPage.has(id))
          .map((id) => (
            <input key={id} type="hidden" name="chosen" value={id} />
          ))}
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li
            key={row.id}
            className="border-control rounded-box flex min-w-0 flex-col gap-2 border p-3 text-sm"
          >
            {row.children}
            {canManage && row.different && (
              <Check
                name="chosen"
                value={row.id}
                checked={all || ids.has(row.id)}
                disabled={all}
                onChange={(event) => toggle(row.id, event.target.checked)}
              >
                <span className="sr-only">{row.title}: </span>
                Überschreiben
              </Check>
            )}
          </li>
        ))}
      </ul>
      {children}
      {choice.dropped && (
        <Notice>
          Die Vorschau wurde neu berechnet. Deine Auswahl ist aufgehoben.
        </Notice>
      )}
      {different > 0 &&
        (canManage ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-semibold">Überschreiben</legend>
            <Check
              name="all"
              checked={all}
              onChange={(event) =>
                setChoice((current) => ({
                  ...current,
                  all: event.target.checked,
                  dropped: false,
                }))
              }
            >
              Alle abweichenden Aufgaben überschreiben ({different})
            </Check>
            <p role="status" className="text-muted text-sm">
              {count === 0
                ? "Nichts gewählt. Abweichende Aufgaben bleiben unverändert."
                : `Zum Überschreiben gewählt: ${count} von ${different}.`}
            </p>
          </fieldset>
        ) : (
          <p className="text-sm">
            Ob abweichende Aufgaben überschrieben werden, entscheidet ein
            Projektverwalter. Dein Import lässt sie unverändert.
          </p>
        ))}
      {notice}
      <SubmitButton busy={pending}>Import starten</SubmitButton>
    </form>
  );
}

/** Goes on with an execution that stopped, with the choice it started with. */
export function ResumeForm(props: Props) {
  const { action, pending, onSubmit, notice } = useExecution(props.path);
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-2">
      <Hidden {...props} />
      {notice}
      <SubmitButton busy={pending}>Import fortsetzen</SubmitButton>
    </form>
  );
}
