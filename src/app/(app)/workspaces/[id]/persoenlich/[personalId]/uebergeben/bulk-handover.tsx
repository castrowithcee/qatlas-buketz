"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import {
  HandoverFields,
  HandoverPreviewNote,
  RefusalNote,
  usePlaceHandover,
  type HandedPlace,
} from "@/app/_ui/handover";
import {
  handOverPagesAction,
  previewPagesHandoverAction,
  type PagesPreview,
  type Refused,
} from "@/app/_ui/handover-actions";
import { MovePreview } from "@/app/_ui/page-sheets";
import { reloadPlace } from "@/app/_ui/page-tree-store";
import { PlacePicker, type PickedPlace } from "@/app/_ui/place-picker";
import { offerUndo } from "@/app/_ui/undo";

type HandedPage = { id: string; title: string; version: number };

const NO_ANSWER: Refused = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und deine Anmeldung und versuche es erneut.",
};

/** Hands over several pages, projects or bases at once, each all or none. */
export function BulkHandover({
  workspaceId,
  personalId,
  pages,
  places,
  projects,
  bases,
}: {
  workspaceId: string;
  personalId: string;
  pages: HandedPage[];
  /** Of the team, which take pages. */
  places: PickedPlace[];
  projects: HandedPlace[];
  bases: HandedPlace[];
}) {
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <h2 className="text-lg font-semibold">Mehreres ans Team übergeben</h2>
      <Pages personalId={personalId} pages={pages} places={places} />
      <Places workspaceId={workspaceId} kind="project" places={projects} />
      <Places workspaceId={workspaceId} kind="base" places={bases} />
    </div>
  );
}

/** Which of them are chosen; what is gone does not count any more. */
function useChosen<T extends { id: string }>(all: T[]) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  return {
    chosen: all.filter(({ id }) => ids.has(id)),
    has: (id: string) => ids.has(id),
    toggle(id: string) {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      setIds(next);
    },
    setAll: (on: boolean) => setIds(new Set(on ? all.map(({ id }) => id) : [])),
  };
}

function Choices<T extends { id: string }>({
  legend,
  all,
  name,
  choice,
}: {
  legend: string;
  all: T[];
  name: (item: T) => string;
  choice: ReturnType<typeof useChosen<T>>;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col">
      <legend className="mb-1">{legend}</legend>
      <Check
        checked={choice.chosen.length === all.length}
        onChange={(event) => choice.setAll(event.target.checked)}
      >
        <span className="font-semibold">Alle auswählen</span>
      </Check>
      {all.map((item) => (
        <Check
          key={item.id}
          checked={choice.has(item.id)}
          onChange={() => choice.toggle(item.id)}
        >
          <span className="wrap-anywhere">{name(item)}</span>
        </Check>
      ))}
    </fieldset>
  );
}

/** One form with its button, which waits for the answer before. */
function Section({
  title,
  submit,
  onSend,
  children,
}: {
  title: string;
  submit: string;
  onSend: () => Promise<unknown>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    await onSend();
    setBusy(false);
  }
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h3 className="font-semibold">{title}</h3>
      <form onSubmit={send} className="flex flex-col gap-4 text-sm">
        {children}
        <Button
          type="submit"
          look="primary"
          aria-busy={busy}
          className="self-start"
        >
          {busy ? "Wird gesendet…" : submit}
        </Button>
      </form>
    </section>
  );
}

function Pages({
  personalId,
  pages,
  places,
}: {
  personalId: string;
  pages: HandedPage[];
  places: PickedPlace[];
}) {
  const choice = useChosen(pages);
  const [targetId, setTargetId] = useState("");
  const [shown, setShown] = useState<(PagesPreview & { of: string }) | null>(
    null,
  );
  const [refusal, setRefusal] = useState<Refused>();
  const target = places.find(({ id }) => id === targetId);
  const of = JSON.stringify([targetId, choice.chosen.map(({ id }) => id)]);
  // An answer may come after something else was chosen.
  const preview = shown?.of === of ? shown : null;

  if (pages.length === 0 || places.length === 0) {
    return (
      <section aria-label="Seiten" className="flex flex-col gap-2">
        <h3 className="font-semibold">Seiten</h3>
        <p className="text-muted text-sm">
          {pages.length === 0
            ? "In deinem Bereich liegen keine Seiten."
            : "Es gibt keinen Teamspace und kein Projekt des Teams, in dem du bearbeiten darfst."}
        </p>
      </section>
    );
  }

  async function send() {
    setRefusal(undefined);
    if (choice.chosen.length === 0 || !target) {
      return setRefusal({
        status: "refused",
        message: "Wähle zuerst Seiten und einen Ort.",
      });
    }
    const answer = await (
      preview
        ? handOverPagesAction(
            choice.chosen.map(({ id, version }) => ({ id, version })),
            target.id,
            preview.seen,
          )
        : previewPagesHandoverAction(
            choice.chosen.map(({ id }) => id),
            target.id,
          )
    ).catch(() => NO_ANSWER);
    if (answer.status === "preview") return setShown({ ...answer, of });
    setShown(null);
    if (answer.status === "refused") return setRefusal(answer);
    offerUndo({
      text:
        answer.total === 1
          ? `1 Seite liegt jetzt in „${target.name}“.`
          : `${answer.total} Seiten liegen jetzt in „${target.name}“.`,
    });
    choice.setAll(false);
    reloadPlace(personalId);
    reloadPlace(target.id);
  }

  return (
    <Section
      title="Seiten"
      submit={preview ? "Seiten übergeben" : "Vorschau für Seiten"}
      onSend={send}
    >
      {refusal && (
        <RefusalNote
          refusal={refusal}
          names={pages.map(({ id, title }) => ({ id, name: title }))}
        />
      )}
      <Choices
        legend="Seiten mit ihren Unterseiten"
        all={pages}
        name={({ title }) => title}
        choice={choice}
      />
      <PlacePicker
        label="Teamspace oder Projekt"
        name="target"
        empty="Ort wählen"
        places={places}
        value={targetId}
        onChange={setTargetId}
      />
      <div aria-live="polite">
        {preview?.message && <Notice tone="error">{preview.message}</Notice>}
        {preview && target && (
          <MovePreview
            preview={preview}
            name={target.name}
            team
            selected={choice.chosen.length}
            // Moving several pages copies nothing.
            copyLeft={false}
            onCopyLeft={() => {}}
          />
        )}
      </div>
    </Section>
  );
}

const PLACES = {
  project: { title: "Projekte", legend: "Projekte mit allen Inhalten" },
  base: { title: "Bases", legend: "Bases mit allen Inhalten" },
};

function Places({
  workspaceId,
  kind,
  places,
}: {
  workspaceId: string;
  kind: keyof typeof PLACES;
  places: HandedPlace[];
}) {
  const choice = useChosen(places);
  const handover = usePlaceHandover(workspaceId, kind, choice.chosen);
  const { preview, refusal } = handover;
  const { title, legend } = PLACES[kind];

  if (places.length === 0) {
    return (
      <section aria-label={title} className="flex flex-col gap-2">
        <h3 className="font-semibold">{title}</h3>
        <p className="text-muted text-sm">
          In deinem Bereich liegen keine {title}.
        </p>
      </section>
    );
  }
  return (
    <Section
      title={title}
      submit={preview ? `${title} übergeben` : `Vorschau für ${title}`}
      onSend={async () => {
        if (await handover.send()) choice.setAll(false);
      }}
    >
      {refusal && <RefusalNote refusal={refusal} names={places} />}
      <Choices
        legend={legend}
        all={places}
        name={({ name }) => name}
        choice={choice}
      />
      <HandoverFields handover={handover} />
      <div aria-live="polite">
        {preview && <HandoverPreviewNote preview={preview} />}
      </div>
    </Section>
  );
}
