"use server";

import { refresh } from "next/cache";
import { actor } from "@/app/_ui/field-actions";
import type { SaveAnswer } from "@/app/_ui/rules/types";
import { automationCreationSchema } from "@/lib/api/endpoints/automatisierung";
import {
  changeAutomation,
  createAutomation,
  MAX_AUTOMATIONS,
  removeAutomation,
  type InvalidAutomation,
} from "@/lib/automations";
import { runPage } from "./rule-data";

const FORBIDDEN =
  "Du darfst die Regeln dieses Projekts nicht (mehr) verwalten. Gespeichert ist nichts.";
const GONE = "Diese Regel gibt es nicht mehr. Gespeichert ist nichts.";
const CONFLICT =
  "Die Regel wurde inzwischen geändert. Nichts wurde überschrieben.";
/** Somebody made more of the rule than this window shows. */
const WORKFLOW = {
  read_only:
    "Das ist inzwischen ein Workflow, der sich hier nicht ändern lässt. Gespeichert ist nichts.",
  unpublished: "Der Workflow ist noch nicht veröffentlicht.",
};

const invalid = ({ field }: InvalidAutomation) =>
  field === "trigger"
    ? "Der Auslöser geht so nicht (mehr). Prüfe Feld und Wert."
    : "Die Aktion geht so nicht (mehr). Prüfe die Auswahl und den Wert.";

/** Creates a rule, or changes the one given. */
export async function saveRuleAction(
  projectId: string,
  rule: { id: string; version: number } | null,
  input: unknown,
): Promise<SaveAnswer> {
  const refused = (message: string, version?: number): SaveAnswer => ({
    status: "refused",
    message,
    version,
  });
  const parsed = automationCreationSchema.safeParse(input);
  if (!parsed.success) return refused("Prüfe deine Eingaben.");
  const result = rule
    ? await changeAutomation(await actor(), projectId, rule.id, {
        ...parsed.data,
        version: rule.version,
      })
    : await createAutomation(await actor(), projectId, parsed.data);
  switch (result.status) {
    case "created":
    case "changed":
      refresh();
      return { status: "saved" };
    case "version_conflict":
      refresh();
      return refused(CONFLICT, result.currentVersion);
    case "invalid":
      return refused(invalid(result));
    case "limit_reached":
      return refused(
        `Dieses Projekt hat schon ${MAX_AUTOMATIONS} Regeln. Lösche zuerst eine.`,
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "not_found":
      return refused(GONE);
    case "read_only":
    case "unpublished":
      return refused(WORKFLOW[result.status]);
  }
}

/** Null once switched, else why not. */
export async function setRuleActiveAction(
  projectId: string,
  ruleId: string,
  version: number,
  active: boolean,
): Promise<string | null> {
  const result = await changeAutomation(await actor(), projectId, ruleId, {
    active: active === true,
    version,
  });
  if (result.status === "changed") {
    refresh();
    return null;
  }
  if (result.status === "invalid") {
    return result.field === "trigger"
      ? "Die Regel lässt sich nicht einschalten: Das Feld des Auslösers gibt es nicht mehr. Bearbeite die Regel und wähle neu."
      : "Die Regel lässt sich nicht einschalten: Das Ziel der Aktion ist nicht mehr verfügbar. Bearbeite die Regel und wähle neu.";
  }
  if (result.status === "version_conflict") refresh();
  return {
    version_conflict: CONFLICT,
    forbidden: FORBIDDEN,
    not_found: GONE,
    ...WORKFLOW,
  }[result.status];
}

/** Null once deleted, else why not. */
export async function removeRuleAction(
  projectId: string,
  ruleId: string,
  version: number,
): Promise<string | null> {
  const result = await removeAutomation(
    await actor(),
    projectId,
    ruleId,
    version,
  );
  if (result.status === "removed" || result.status === "version_conflict") {
    refresh();
  }
  return result.status === "removed"
    ? null
    : {
        version_conflict: CONFLICT,
        forbidden: FORBIDDEN,
        not_found: GONE,
      }[result.status];
}

export async function loadRunsAction(
  workspaceId: string,
  projectId: string,
  ruleId: string,
  after: string | null,
) {
  if (after !== null && !/^\d{1,18}$/.test(after)) return null;
  return runPage(await actor(), workspaceId, projectId, ruleId, after);
}
