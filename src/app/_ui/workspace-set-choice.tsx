import {
  WORKSPACE_SETS,
  type WorkspaceSet,
} from "@/lib/workspaces/begin-rules";
import { RadioRow } from "./choice";

export const SET_WORDS: Record<
  WorkspaceSet,
  { label: string; detail: string }
> = {
  private: {
    label: "Privat",
    detail: "Zuhause, private Vorhaben und Haushaltsbuch",
  },
  team: {
    label: "Team",
    detail: "Gemeinsame Abläufe, ein erstes Projekt und Ideen",
  },
  company: {
    label: "Unternehmen",
    detail: "Handbuch, Personal, Kunden und Projekte",
  },
};

const FIELD = "begin";

/** What a form with the choice says. Null for an empty workspace, also when nothing was chosen. */
export const readWorkspaceSet = (form: FormData): WorkspaceSet | null =>
  WORKSPACE_SETS.find((set) => set === form.get(FIELD)) ?? null;

/** What a workspace begins with. preset: null for an empty one. */
export function WorkspaceSetChoice({
  preset,
}: {
  preset: WorkspaceSet | null;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="sr-only">Womit beginnen?</legend>
      {WORKSPACE_SETS.map((set) => (
        <RadioRow
          key={set}
          name={FIELD}
          value={set}
          defaultChecked={set === preset}
          {...SET_WORDS[set]}
        />
      ))}
      <RadioRow
        name={FIELD}
        value=""
        defaultChecked={preset === null}
        label="Leer"
        detail="Du legst alles selbst an"
      />
      <p className="text-muted mt-1 text-sm">
        Alles lässt sich danach ändern oder löschen.
      </p>
    </fieldset>
  );
}
