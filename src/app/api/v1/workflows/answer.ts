import { errors } from "@/lib/api/errors";
import { WORKFLOW_DIRECTORY } from "@/lib/workflows/areas";
import { arrange } from "@/lib/workflows/arrange";
import type { Finding } from "@/lib/workflows/check";
import type { WorkflowState } from "@/lib/workflows/operations";
import { readWorkflow, type Workflow } from "@/lib/workflows/schema";
import { describeFindings, loadWorkflowTexts } from "@/lib/workflows/texts";

/** What the routes of workflows answer with. */

export const shown = ({ placeId, placeKind, ...state }: WorkflowState) => ({
  ...state,
  place: { kind: placeKind, id: placeId },
});

export const described = async (findings: Finding[], document: Workflow) =>
  describeFindings(
    findings,
    document,
    WORKFLOW_DIRECTORY,
    await loadWorkflowTexts("en"),
  );

/** With positions, or without any. */
export const positioned = (
  document: Workflow,
  positions: "true" | "false" | undefined,
): Workflow =>
  positions === "true"
    ? arrange(document)
    : {
        ...document,
        steps: document.steps.map(({ id, type, settings }) => ({
          id,
          type,
          settings,
        })),
      };

/** The document of a request, or a 400 that names step and path of what is wrong with it. */
export function readDocument(input: unknown): Workflow {
  const read = readWorkflow(input);
  if (read.ok) return read.workflow;
  throw errors.invalidRequest(
    read.issues
      .map(({ stepId, path, message }) => {
        const where = ["document", path].filter(Boolean).join(".");
        return `${stepId === null ? "" : `Step '${stepId}', `}${where}: ${message}`;
      })
      .join(" "),
    ["document", read.issues[0]?.path].filter(Boolean).join("."),
  );
}

type Refusal =
  | { status: "not_found" | "forbidden" | "no_draft" | "unpublished" }
  | { status: "locked" | "restricted" }
  | { status: "limit_reached" | "button_taken" }
  | { status: "version_conflict"; currentVersion: number }
  | { status: "invalid"; message: string }
  | { status: "unusable"; stepId: string; message: string }
  | { status: "incomplete"; findings: Finding[]; document: Workflow };

export async function throwWorkflowRefusal(refusal: Refusal): Promise<never> {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden();
    case "locked":
    case "restricted":
      throw errors.baseProtected(refusal.status);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
    case "invalid":
      throw errors.invalidRequest(refusal.message, "document");
    case "unusable":
      throw errors.invalidRequest(
        `Step '${refusal.stepId}': ${refusal.message}`,
        "document",
      );
    case "incomplete":
      throw errors.workflowIncomplete(
        await described(refusal.findings, refusal.document),
      );
    case "no_draft":
      throw errors.conflict(
        "There is no draft, what is published is up to date.",
        undefined,
        "Change the document first.",
      );
    case "unpublished":
      throw errors.conflict(
        "The workflow is not published yet, so there is nothing to switch on.",
        "active",
        "Publish it first.",
      );
    case "limit_reached":
      throw errors.conflict(
        "The place has as many workflows as it takes.",
        undefined,
        "Delete one that is no longer needed.",
      );
    case "button_taken":
      throw errors.conflict(
        "The button that sets it off has another workflow.",
        undefined,
        "Delete that one first.",
      );
  }
}
