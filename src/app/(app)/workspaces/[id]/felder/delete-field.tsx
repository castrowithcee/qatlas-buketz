"use client";

import { useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { entryTime } from "../projekte/[projectId]/aufgaben/detail/entry-time";
import { Select } from "@/app/_ui/choice";
import type { Refusal } from "@/app/_ui/entry-table";
import { SavedFieldValues, type ListedValue } from "@/app/_ui/field-values";
import { FormSheet } from "@/app/_ui/form-sheet";
import { OptionSign } from "@/app/_ui/option-sign";
import { offerUndo } from "@/app/_ui/undo";
import type { FieldDeletionPreview, OptionDeletionPreview } from "@/lib/fields";
import {
  deleteFieldAction,
  deleteOptionAction,
  restoreDeletedFieldAction,
  restoreDeletedOptionAction,
} from "./delete-actions";

const NO_ANSWER = "Der Server hat nicht geantwortet. Versuche es erneut.";
const noAnswer = () => ({
  status: "refused" as const,
  message: NO_ANSWER,
  version: undefined,
});

const offerRestore = (
  name: string,
  restore: () => Promise<string | undefined>,
) =>
  offerUndo({
    text: `„${name}“ ist gelöscht.`,
    focus: true,
    async undo() {
      const message = await restore();
      return message
        ? { ok: false, message: `„${name}“: ${message}` }
        : { ok: true, message: `„${name}“ ist wiederhergestellt.` };
    },
  });

function Counts({ values }: { values: FieldDeletionPreview["values"] }) {
  const parts = [
    [values.tasks, "Aufgabe", "Aufgaben"],
    [values.pages, "Seite", "Seiten"],
    [values.projects, "Projekt", "Projekten"],
  ] as const;
  const named = parts
    .filter(([count]) => count > 0)
    .map(([count, one, more]) => `${count} ${count === 1 ? one : more}`);
  return (
    <p>
      Verwendet an {named.join(", ").replace(/, ([^,]*)$/, " und $1")}
      {values.hidden > 0 && `, davon ${values.hidden} für dich verborgen`}.
    </p>
  );
}

const WayBack = ({ until }: { until: string | null }) => (
  <p className="text-muted">
    {until
      ? `Bis ${entryTime(until)} kannst du es aus dem Papierkorb zurückholen.`
      : "Du kannst es aus dem Papierkorb zurückholen."}
  </p>
);

type Target = { id: string; name: string; version: number };

/**
 * Deleting a field: an unused one goes at once with a way back, a used one after a sheet. `remove`
 * returns what was refused, `sheet` has to stay rendered.
 */
export function useFieldDeletion(workspaceId: string) {
  const [asked, setAsked] = useState<{
    target: Target;
    preview: FieldDeletionPreview;
  }>();
  const [error, setError] = useState<string>();

  async function remove(target: Target): Promise<Refusal | undefined> {
    const answer = await deleteFieldAction(
      workspaceId,
      target.id,
      target.version,
      false,
    ).catch(noAnswer);
    if (answer.status === "refused") return answer;
    if (answer.status === "used") {
      setError(undefined);
      setAsked({ target, preview: answer.preview });
      return;
    }
    offerRestore(target.name, () =>
      restoreDeletedFieldAction(workspaceId, target.id, answer.version),
    );
  }

  async function confirm() {
    const { target, preview } = asked!;
    const answer = await deleteFieldAction(
      workspaceId,
      target.id,
      target.version,
      true,
    ).catch(noAnswer);
    if (answer.status !== "refused") return setAsked(undefined);
    setError(answer.message);
    if (answer.version !== undefined) {
      setAsked({ preview, target: { ...target, version: answer.version } });
    }
  }

  const sheet =
    asked &&
    createPortal(
      <FormSheet
        title={`„${asked.target.name}“ löschen`}
        submit="Löschen"
        look="danger"
        error={error}
        onClose={() => setAsked(undefined)}
        onSend={confirm}
      >
        {asked.preview.values.total > 0 && (
          <Counts values={asked.preview.values} />
        )}
        {asked.preview.projects.total > 0 && (
          <p>
            {asked.preview.projects.total === 1
              ? "1 Projekt nutzt das Feld und behält"
              : `${asked.preview.projects.total} Projekte nutzen das Feld und behalten`}{" "}
            es samt Werten als eigenes.
          </p>
        )}
        <WayBack until={asked.preview.restorableUntil} />
      </FormSheet>,
      document.body,
    );

  return { remove, sheet };
}

/** The values of a field with deleting and replacing them. */
export function DeletableFieldValues({
  workspaceId,
  fieldId,
  ...props
}: { workspaceId: string; fieldId: string } & ComponentProps<
  typeof SavedFieldValues
>) {
  const [asked, setAsked] = useState<{
    value: ListedValue;
    version: number;
    preview: OptionDeletionPreview;
  }>();
  const [error, setError] = useState<string>();

  const send = (
    value: ListedValue,
    version: number,
    replaceWith: string | null,
    confirmed: boolean,
  ) =>
    deleteOptionAction(
      workspaceId,
      fieldId,
      value.id,
      version,
      replaceWith,
      confirmed,
    ).catch(noAnswer);

  /** Tells what came of it, when there is something to tell. */
  function tell(
    value: ListedValue,
    answer: Awaited<ReturnType<typeof send>>,
    replaced: boolean,
  ) {
    if (answer.status === "deactivated") {
      offerUndo({
        text: `„${value.name}“ wird noch verwendet und ist jetzt deaktiviert.`,
      });
    } else if (answer.status === "deleted" && !replaced) {
      offerRestore(value.name, () =>
        restoreDeletedOptionAction(
          workspaceId,
          fieldId,
          value.id,
          answer.version,
        ),
      );
    }
  }

  async function remove(value: ListedValue): Promise<Refusal | undefined> {
    const answer = await send(value, value.version, null, false);
    if (answer.status === "refused") return answer;
    if (answer.status !== "used") return void tell(value, answer, false);
    setError(undefined);
    setAsked({ value, version: value.version, preview: answer.preview });
  }

  async function confirm(form: FormData) {
    const { value, version, preview } = asked!;
    const replaceWith = String(form.get("replaceWith") ?? "") || null;
    const answer = await send(value, version, replaceWith, true);
    if (answer.status !== "refused") {
      tell(value, answer, replaceWith !== null);
      return setAsked(undefined);
    }
    setError(answer.message);
    if (answer.version !== undefined) {
      setAsked({ value, preview, version: answer.version });
    }
  }

  return (
    <>
      <SavedFieldValues {...props} onDelete={props.change && remove} />
      {asked &&
        createPortal(
          <FormSheet
            title={`„${asked.value.name}“ löschen`}
            submit="Löschen"
            look="danger"
            error={error}
            onClose={() => setAsked(undefined)}
            onSend={confirm}
          >
            {asked.preview.values.total > 0 && (
              <Counts values={asked.preview.values} />
            )}
            {asked.preview.defaults.total > 0 && (
              <p>
                {asked.preview.defaults.total === 1
                  ? "Standardwert in 1 Projekt."
                  : `Standardwert in ${asked.preview.defaults.total} Projekten.`}
              </p>
            )}
            <Select
              label="Ersetzen durch"
              name="replaceWith"
              empty="Nicht ersetzen"
              options={props.values
                .filter((one) => one.active && one.id !== asked.value.id)
                .map((one) => ({
                  id: one.id,
                  name: one.name,
                  sign: <OptionSign color={one.color} icon={one.icon} />,
                }))}
            />
            <p className="text-muted">
              Ohne Ersatz bleibt der Wert dort lesbar, ist aber nicht mehr
              wählbar. Ein Ersatz gilt überall und lässt sich nicht
              zurücknehmen.
            </p>
          </FormSheet>,
          document.body,
        )}
    </>
  );
}
