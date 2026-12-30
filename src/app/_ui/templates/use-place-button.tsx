"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { basePath, projectPath, teamspacePath } from "@/lib/auth/routes";
import type { PlaceTemplateKind } from "@/lib/templates/rules";
import { Button } from "../button";
import { NO_ANSWER } from "../button-run";
import { Segmented } from "../choice";
import { useOwnPlaces } from "../own-places";
import { pollUntil } from "../poll";
import { createPlaceAction, templateUseAction } from "./actions";
import { newPlaces } from "./new-places";
import { TemplatePicker, type TemplateRun } from "./picker";
import { omittedText, TEMPLATE_WORDS } from "./words";

const PATHS = {
  project: projectPath,
  teamspace: teamspacePath,
  base: basePath,
};

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

/** Asks until the worker is done. Null once the window is closed. */
const waitForPlace = (useId: string, signal: AbortSignal) =>
  pollUntil(async () => {
    const answer = await templateUseAction(useId);
    return answer.status === "pending" ? null : answer;
  }, signal);

const Context = createContext<(() => void) | null>(null);

/** Where the account may create a base. */
export type BaseAreas = { team: boolean; personal: boolean };

/**
 * Holds the window of the buttons "Vorlage" inside it. The window must not sit at a button: the empty
 * state and with it the button go as soon as the new place arrives.
 */
export function PlaceTemplates({
  workspaceId,
  kind,
  areas,
  children,
}: {
  workspaceId: string;
  kind: PlaceTemplateKind;
  /** Of bases alone, the other places are made for the team. */
  areas?: BaseAreas;
  children: ReactNode;
}) {
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const seesTemplates = useOwnPlaces().templates.has(workspaceId);
  const offered = seesTemplates && (!areas || areas.team || areas.personal);
  const [area, setArea] = useState<"team" | "personal">("team");
  const personal = !!areas && (!areas.team || area === "personal");

  async function use(templateId: string, _: string, run: TemplateRun) {
    let answer = await createPlaceAction(templateId, run.name, personal).catch(
      lost,
    );
    if (answer.status === "ordered") {
      run.onWaiting();
      const done = await waitForPlace(answer.useId, run.signal);
      if (!done) return null;
      answer = done;
    }
    if (run.signal.aborted) return null;
    if (answer.status === "refused") return answer.message;
    if (answer.status !== "created") return null;
    newPlaces.set(answer.id, omittedText(answer.omitted));
    setOpen(false);
    router.push(PATHS[kind](workspaceId, answer.id));
    return null;
  }

  return (
    <Context value={offered ? () => setOpen(true) : null}>
      {children}
      {isOpen && (
        <TemplatePicker
          workspaceId={workspaceId}
          kind={kind}
          options={
            areas?.personal &&
            (areas.team ? (
              <Segmented
                label="Ort"
                name="area"
                options={[
                  { id: "team", label: "Im Team" },
                  { id: "personal", label: "Persönlich" },
                ]}
                value={area}
                onChange={setArea}
              />
            ) : (
              <p>Die Base entsteht in deinem persönlichen Bereich.</p>
            ))
          }
          onUse={use}
          onClose={() => setOpen(false)}
        />
      )}
    </Context>
  );
}

/** The button "Vorlage" beside the one that creates an empty place. Nothing for a guest. */
export function PlaceTemplateButton({
  kind,
  compact,
}: {
  kind: PlaceTemplateKind;
  /** A phone shows the sign alone. */
  compact?: boolean;
}) {
  const open = useContext(Context);
  if (!open) return null;
  return (
    <Button
      icon="template"
      compact={compact}
      label={compact ? TEMPLATE_WORDS[kind].make : undefined}
      aria-haspopup="dialog"
      onClick={open}
    >
      Vorlage
    </Button>
  );
}
