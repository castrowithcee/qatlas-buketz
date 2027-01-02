import { findNotRunnable } from "@/lib/automations/as-workflow";
import type { PlaceKind } from "@/lib/permissions";
import { WORKFLOW_DIRECTORY } from "./areas";
import { checkWorkflow, type Finding } from "./check";
import type { Directory } from "./directory";
import type { Workflow } from "./schema";

/** What keeps the workflow from being published in a place of this kind. */
export function checkForPublishing(
  workflow: Workflow,
  place: PlaceKind,
  directory: Directory = WORKFLOW_DIRECTORY,
): Finding[] {
  const findings = checkWorkflow(workflow, place, directory);
  const faulty = new Set(findings.map(({ stepId }) => stepId));
  return [
    ...findings,
    ...findNotRunnable(workflow).filter(({ stepId }) => !faulty.has(stepId)),
  ];
}
