"use client";

import { useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Segmented, Select } from "@/app/_ui/choice";
import { ColorSelect } from "@/app/_ui/color";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import type { Color } from "@/lib/catalogs/rules";
import {
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_LINK_LABEL_MAX_LENGTH,
  PROJECT_LINK_URL_MAX_LENGTH,
  PROJECT_LINKS_MAX,
  type ProjectLink,
} from "@/lib/projects/details";
import { changeDetailsAction, type DetailValues } from "../../actions";
import { SafeMarkdown } from "../aufgaben/markdown";

const LABELS: Record<keyof DetailValues, string> = {
  statusId: "Status",
  leadId: "Leitung",
  startDate: "Beginn",
  targetDate: "Zieltermin",
  color: "Farbe",
  description: "Beschreibung",
  links: "Links",
};
const KEYS = Object.keys(LABELS) as (keyof DetailValues)[];
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * After a refusal: what was changed stays, the rest follows what is stored now, so that the next
 * save does not undo what others changed meanwhile. `both` names what both sides changed.
 */
function rebase(entered: DetailValues, base: DetailValues, now: DetailValues) {
  const values = Object.fromEntries(
    KEYS.map((key) => [
      key,
      same(entered[key], base[key]) ? now[key] : entered[key],
    ]),
  ) as DetailValues;
  const both = KEYS.filter(
    (key) =>
      !same(entered[key], base[key]) &&
      !same(now[key], base[key]) &&
      !same(now[key], entered[key]),
  ).map((key) => LABELS[key]);
  return { values, both };
}

const inputs = ({ links, ...values }: DetailValues) => ({
  ...Object.fromEntries(
    Object.entries(values).map(([name, text]) => [name, [text]]),
  ),
  ...Object.fromEntries(
    links.flatMap((link, i) => [
      [`linkLabel.${i}`, [link.label]],
      [`linkUrl.${i}`, [link.url]],
    ]),
  ),
});

export function ProjectDetailsForm({
  projectId,
  version,
  details,
  statuses,
  leads,
}: {
  projectId: string;
  version: number;
  details: DetailValues;
  /** The active ones and the one of the project. */
  statuses: { id: string; name: string }[];
  leads: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(changeDetailsAction, null);
  const rebased =
    state?.entered && state.base !== undefined
      ? rebase(state.entered, JSON.parse(state.base) as DetailValues, details)
      : null;
  const { shown, form, edit } = useDraft(
    { version, base: details, values: details },
    {
      answer: state,
      unsaved: rebased && { version, base: details, values: rebased.values },
      fields: (next) => inputs(next.values),
    },
  );
  // Kept from the render of the answer: later refreshes of the page do not change what it said.
  const [answered, setAnswered] = useState<{
    state: unknown;
    both: string[];
  }>({ state: null, both: [] });
  if (answered.state !== state) {
    setAnswered({ state, both: rebased?.both ?? [] });
  }
  const [view, setView] = useState<"write" | "preview">("write");
  const { values } = shown;
  const set = (patch: Partial<DetailValues>) =>
    edit((draft) => ({ ...draft, values: { ...draft.values, ...patch } }));
  const bound = (name: Exclude<keyof DetailValues, "links">) => ({
    name,
    value: values[name],
    onChange: ({ target }: { target: { value: string } }) =>
      set({ [name]: target.value }),
  });
  const setLink = (index: number, patch: Partial<ProjectLink>) =>
    set({
      links: values.links.map((link, i) =>
        i === index ? { ...link, ...patch } : link,
      ),
    });

  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={shown.version} />
      <input type="hidden" name="base" value={JSON.stringify(shown.base)} />
      <Select
        label="Status"
        {...bound("statusId")}
        options={statuses}
        empty="Keiner"
      />
      <Select
        label="Leitung"
        {...bound("leadId")}
        options={leads}
        empty="Keine"
      />
      <Field label="Beginn" type="date" {...bound("startDate")} />
      <Field label="Zieltermin" type="date" {...bound("targetDate")} />
      <ColorSelect
        value={(values.color || undefined) as Color | undefined}
        empty="Keine"
        onChange={({ target }) => set({ color: target.value })}
      />
      {/* Switching the view is no input, so it must not start a draft. */}
      <div onChange={(event) => event.stopPropagation()}>
        <Segmented
          label="Beschreibung: Ansicht"
          name="view"
          value={view}
          options={[
            { id: "write", label: "Schreiben" },
            { id: "preview", label: "Vorschau" },
          ]}
          onChange={setView}
        />
      </div>
      {view === "preview" &&
        (values.description ? (
          <SafeMarkdown>{values.description}</SafeMarkdown>
        ) : (
          <p className="text-muted text-sm">Noch kein Text.</p>
        ))}
      <div className={view === "preview" ? "hidden" : undefined}>
        <TextArea
          label="Beschreibung (Markdown)"
          maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
          {...bound("description")}
        />
      </div>
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-1 text-sm">Links</legend>
        {values.links.map((link, i) => (
          <div
            key={i}
            className="border-line rounded-box flex flex-col gap-2 border p-3"
          >
            <Field
              label={`Bezeichnung von Link ${i + 1}`}
              name={`linkLabel.${i}`}
              value={link.label}
              maxLength={PROJECT_LINK_LABEL_MAX_LENGTH}
              onChange={({ target }) => setLink(i, { label: target.value })}
            />
            <Field
              label={`Adresse von Link ${i + 1}`}
              name={`linkUrl.${i}`}
              type="url"
              value={link.url}
              maxLength={PROJECT_LINK_URL_MAX_LENGTH}
              onChange={({ target }) => setLink(i, { url: target.value })}
            />
            <Button
              className="self-start text-sm"
              onClick={() =>
                set({ links: values.links.filter((_, other) => other !== i) })
              }
            >
              Link {i + 1} entfernen
            </Button>
          </div>
        ))}
        {values.links.length < PROJECT_LINKS_MAX && (
          <Button
            className="self-start text-sm"
            onClick={() =>
              set({ links: [...values.links, { label: "", url: "" }] })
            }
          >
            Link hinzufügen
          </Button>
        )}
      </fieldset>
      {state && (
        <Notice tone={state.tone}>
          {state.message}
          {state.conflict &&
            answered.both.length > 0 &&
            ` Auch inzwischen geändert wurde: ${answered.both.join(", ")}. Speichern überschreibt das.`}
        </Notice>
      )}
      <SubmitButton busy={pending}>Angaben speichern</SubmitButton>
    </form>
  );
}
