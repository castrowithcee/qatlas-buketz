import type { PoolClient } from "pg";
import { ruleOfWorkflow, workflowOfRule } from "@/lib/automations/as-workflow";
import type { InvalidAutomation } from "@/lib/automations/check";
import { checkRule } from "@/lib/automations/check-rule";
import { isId, type AutomationPauseReason } from "@/lib/automations/rules";
import type { Actor } from "@/lib/auth/actor";
import type { Protected } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import type { PlaceKind } from "@/lib/permissions";
import { holdLists } from "@/lib/tasks/lists";
import { instant, personSql } from "@/lib/tasks/sql";
import type { Finding } from "./check";
import { WORKFLOW_DIRECTORY } from "./areas";
import { checkForPublishing } from "./publishing";
import type { Workflow } from "./schema";
import {
  insertWorkflow,
  isFull,
  refuseWorkflows,
  selectPlace,
  trashWorkflow,
  updateWorkflow,
  withWorkflowTrash,
  writingWorkflow,
  type WorkflowRefusal,
} from "./write";

/**
 * Workflows of a project, base, teamspace or personal area. Everything here needs project.manage there, and whatever
 * changes a workflow needs the right to automate of a token as well. Nobody else learns that there are some.
 *
 * What is changed is a draft until somebody publishes it. From then on the workflow acts for that account. Whoever
 * switches it on later takes it over. Rules are workflows too, see lib/automations.
 */

export type WorkflowPlace = { kind: PlaceKind; id: string };

/** Who published something, by now perhaps unknown: the account is gone, or it was before versions were kept. */
type Publication = {
  number: number;
  publishedAt: string | null;
  publishedBy: { id: string; name: string } | null;
  /** Of the agent whose token did it. */
  tokenName: string | null;
};

export type WorkflowState = {
  id: string;
  placeId: string;
  placeKind: PlaceKind;
  /** Empty for one that is called after what it does. */
  name: string;
  active: boolean;
  pausedAt: string | null;
  pauseReason: AutomationPauseReason | "base_restricted" | null;
  /** The account it acts for, of one that was never published who created it. */
  account: { id: string; name: string };
  tokenName: string | null;
  /** What runs, null before the first publication. */
  published: Publication | null;
  /** Whether something is changed that is not published. */
  hasDraft: boolean;
  /** The type of its trigger, of what runs or else of the draft. Null while it has none. */
  trigger: string | null;
  /** The last time it did something or failed to, null before. */
  lastRun: { status: "done" | "failed"; finishedAt: string } | null;
  createdAt: string;
  version: number;
};

export const publicationSql = (x: string) =>
  `'publishedAt', ${instant(`${x}.published_at`)}, 'publishedBy', ${personSql(`${x}.published_by`)},
   'tokenName', ${x}.published_token_name`;
export const STATE_SQL = `a.id, a.place_id AS "placeId", (SELECT p.kind FROM place p WHERE p.id = a.place_id) AS "placeKind",
  a.name, a.paused_at IS NULL AS active,
  ${instant("a.paused_at")} AS "pausedAt", a.pause_reason AS "pauseReason", ${personSql("a.account_id")} AS account,
  a.token_name AS "tokenName",
  CASE WHEN a.published IS NOT NULL
       THEN json_build_object('number', a.published_number, ${publicationSql("a")}) END AS published,
  a.draft IS NOT NULL AS "hasDraft",
  ARRAY(SELECT s ->> 'type' FROM jsonb_array_elements(COALESCE(a.published, a.draft) -> 'steps') s) AS "stepTypes",
  (SELECT json_build_object('status', r.status, 'finishedAt', ${instant("r.finished_at")})
     FROM automation_run r WHERE r.automation_id = a.id AND r.status IN ('done', 'failed')
    ORDER BY r.seq DESC LIMIT 1) AS "lastRun",
  ${instant("a.created_at")} AS "createdAt", a.version`;

export const triggerOfTypes = (types: string[]) =>
  types.find((type) => WORKFLOW_DIRECTORY.step(type)?.kind === "trigger") ??
  null;

export type StateRow = Omit<WorkflowState, "trigger"> & { stepTypes: string[] };
export const toState = ({ stepTypes, ...row }: StateRow): WorkflowState => ({
  ...row,
  trigger: triggerOfTypes(stepTypes),
});

async function selectState(
  client: PoolClient,
  placeId: string,
  id: string,
): Promise<WorkflowState | null> {
  if (!isId(id)) return null;
  const { rows } = await client.query<StateRow>(
    `SELECT ${STATE_SQL} FROM automation a WHERE a.place_id = $1 AND a.id = $2 AND a.deleted_at IS NULL`,
    [placeId, id],
  );
  return rows[0] ? toState(rows[0]) : null;
}

/** With what it lacks to be published, by what is stored, hidden names and all. */
async function told(
  client: PoolClient,
  workflow: WorkflowState,
  stored: Workflow,
) {
  return {
    workflow,
    document: await withoutHidden(client, stored),
    findings: checkForPublishing(stored, workflow.placeKind),
  };
}

type Documents = { published: Workflow | null; draft: Workflow | null };
const selectDocuments = async (
  client: PoolClient,
  id: string,
): Promise<Documents> =>
  (
    await client.query<Documents>(
      "SELECT published, draft FROM automation WHERE id = $1",
      [id],
    )
  ).rows[0]!;

/** The settings that name a project or webhook, which not everybody who manages the place has to see. */
const hidingSettings = ({ type }: Workflow["steps"][number]) =>
  (WORKFLOW_DIRECTORY.step(type)?.settings ?? []).flatMap((setting) =>
    setting.kind === "id" && ["project", "webhook"].includes(setting.of)
      ? [setting.name]
      : [],
  );

/** Those of these projects and webhooks that the actor sees. */
async function selectSeen(
  client: PoolClient,
  ...workflows: Workflow[]
): Promise<ReadonlySet<unknown>> {
  const ids = workflows
    .flatMap(({ steps }) => steps)
    .flatMap((step) => hidingSettings(step).map((name) => step.settings[name]))
    .filter(isId);
  if (ids.length === 0) return new Set();
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM project WHERE id = ANY ($1::uuid[])
     UNION ALL SELECT id FROM webhook WHERE id = ANY ($1::uuid[])`,
    [ids],
  );
  return new Set(rows.map(({ id }) => id));
}

const withSettings = (
  workflow: Workflow,
  change: (step: Workflow["steps"][number], name: string) => unknown,
): Workflow => ({
  ...workflow,
  steps: workflow.steps.map((step) => ({
    ...step,
    settings: {
      ...step.settings,
      ...Object.fromEntries(
        hidingSettings(step)
          .filter((name) => name in step.settings)
          .map((name) => [name, change(step, name)]),
      ),
    },
  })),
});

/** Null in place of each project and webhook that the actor does not see. */
const withoutHidden = async (
  client: PoolClient,
  workflow: Workflow,
): Promise<Workflow> =>
  withSeen(workflow, await selectSeen(client, workflow)).document;

function withSeen(workflow: Workflow, seen: ReadonlySet<unknown>) {
  let hides = false;
  const document = withSettings(workflow, ({ settings }, name) => {
    const value = settings[name];
    const isHidden = isId(value) && !seen.has(value.toLowerCase());
    hides ||= isHidden;
    return isHidden ? null : value;
  });
  return { document, hides };
}

/** What was sent, with the ids in place of each null that withoutHidden put there. */
async function withHidden(
  client: PoolClient,
  sent: Workflow,
  stored: Workflow,
): Promise<Workflow> {
  const seen = await selectSeen(client, stored);
  return withSettings(sent, ({ id, type, settings }, name) => {
    const former = stored.steps.find((step) => step.id === id);
    const value = former?.type === type ? former.settings[name] : undefined;
    return settings[name] === null &&
      isId(value) &&
      !seen.has(value.toLowerCase())
      ? value
      : settings[name];
  });
}

type Told = {
  workflow: WorkflowState;
  /** What is being changed, or what runs when that is the same. A hidden project or webhook is null. */
  document: Workflow;
  /** What keeps that from being published. */
  findings: Finding[];
};

export type GetWorkflowResult = ({ status: "ok" } & Told) | WorkflowRefusal;

export function getWorkflow(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  id: string,
): Promise<GetWorkflowResult> {
  return withActingAccount<GetWorkflowResult>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "read");
    if (refused) return refused;
    const workflow = await selectState(client, placeId, id);
    if (!workflow) return { status: "not_found" };
    const { draft, published } = await selectDocuments(client, workflow.id);
    const stored = (draft ?? published)!;
    return { status: "ok", ...(await told(client, workflow, stored)) };
  });
}

type Stored<T> = { published: T | null; draft: T | null };
export type StoredWorkflow = Pick<
  WorkflowState,
  "id" | "name" | "active" | "pauseReason" | "account" | "createdAt"
> &
  Stored<Workflow> & {
    /** Whether a null there stands for a project or webhook that is hidden from the actor. */
    hides: Record<keyof Stored<Workflow>, boolean>;
  };

/** All of a place with what they are, the oldest first, for an export or a template. Null when the actor may not. */
export function listStoredWorkflows(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
): Promise<StoredWorkflow[] | null> {
  return withActingAccount(actor, async (client) => {
    if (await refuseWorkflows(client, kind, placeId, "read")) return null;
    const { rows } = await client.query<Omit<StoredWorkflow, "hides">>(
      `SELECT a.id, a.name, a.paused_at IS NULL AS active, a.pause_reason AS "pauseReason",
              ${personSql("a.account_id")} AS account, ${instant("a.created_at")} AS "createdAt", a.published, a.draft
         FROM automation a WHERE a.place_id = $1 AND a.deleted_at IS NULL ORDER BY a.created_at, a.id`,
      [placeId],
    );
    const seen = await selectSeen(
      client,
      ...rows.flatMap(({ published, draft }) =>
        [published, draft].filter((one) => one !== null),
      ),
    );
    return rows.map((row) => {
      const published = row.published && withSeen(row.published, seen);
      const draft = row.draft && withSeen(row.draft, seen);
      return {
        ...row,
        published: published && published.document,
        draft: draft && draft.document,
        hides: {
          published: published?.hides ?? false,
          draft: draft?.hides ?? false,
        },
      };
    });
  });
}

export type GetWorkflowVersionResult =
  ({ status: "ok"; document: Workflow } & Publication) | WorkflowRefusal;

/** What was published under this number, now or before. */
export function getWorkflowVersion(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  id: string,
  number: number,
): Promise<GetWorkflowVersionResult> {
  return withActingAccount<GetWorkflowVersionResult>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "read");
    if (refused) return refused;
    if (!(await selectState(client, placeId, id))) {
      return { status: "not_found" };
    }
    const { rows } = await client.query<{
      document: Workflow;
      about: Omit<Publication, "number">;
    }>(
      `SELECT a.published AS document, json_build_object(${publicationSql("a")}) AS about
         FROM automation a WHERE a.id = $1 AND a.published_number = $2
       UNION ALL
       SELECT v.document, json_build_object(${publicationSql("v")})
         FROM automation_version v WHERE v.automation_id = $1 AND v.number = $2`,
      [id, number],
    );
    if (!rows[0]) return { status: "not_found" };
    const { document, about } = rows[0];
    return {
      status: "ok",
      document: await withoutHidden(client, document),
      number,
      ...about,
    };
  });
}

type WriteRefusal = WorkflowRefusal | Protected;

export type CreateWorkflowResult =
  ({ status: "created" } & Told) | WriteRefusal | { status: "limit_reached" };

/** Adds a draft, which does nothing until it is published. */
export function createWorkflow(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  input: { name?: string; document: Workflow },
): Promise<CreateWorkflowResult> {
  return writingWorkflow<CreateWorkflowResult>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "write");
    if (refused) return refused;
    const place = await selectPlace(client, placeId);
    if (await isFull(client, placeId)) return { status: "limit_reached" };
    const id = await insertWorkflow(client, actor, place, {
      ...(input.name !== undefined && { name: input.name }),
      draft: input.document,
    });
    const workflow = (await selectState(client, placeId, id))!;
    return {
      status: "created",
      ...(await told(client, workflow, input.document)),
    };
  }) as Promise<CreateWorkflowResult>;
}

/**
 * Adds a workflow as it was somewhere else, switched off: it would act for somebody who has not looked at it yet. What
 * was published is checked as by publishWorkflow and stays out when the actor could not publish it here, the draft
 * comes as it is. id: null when nothing is left.
 */
export async function addCopiedWorkflow(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  { name, published, draft }: { name: string } & Stored<Workflow>,
): Promise<{ id: string | null; isPublished: boolean }> {
  const nothing = { id: null, isPublished: false };
  const made = await writingWorkflow(actor, async (client) => {
    if (await refuseWorkflows(client, kind, placeId, "write")) return nothing;
    await holdLists(client, placeId);
    const place = await selectPlace(client, placeId);
    const rule =
      published && checkForPublishing(published, kind).length === 0
        ? ruleOfWorkflow(published)
        : null;
    const parts = { trigger: true, action: true, reach: true };
    const checked = rule && (await checkRule(client, place, rule, parts));
    const usable =
      checked && "ok" in checked
        ? workflowOfRule(checked.ok, published!)
        : null;
    if ((!usable && !draft) || (await isFull(client, placeId))) return nothing;
    const id = await insertWorkflow(client, actor, place, {
      name,
      ...(usable
        ? { published: usable, active: false, draft }
        : { draft: draft! }),
    });
    return { id, isPublished: usable !== null };
  });
  return "id" in made ? made : nothing;
}

type Written<T> = T | WriteRefusal | VersionConflict;

/** Runs a change of a workflow that is there and has this version. */
function changing<T extends { status: string }>(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  id: string,
  version: number,
  work: (client: PoolClient, before: WorkflowState) => Promise<T>,
): Promise<Written<T> | InvalidAutomation> {
  return writingWorkflow<Written<T>>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind, placeId, "write");
    if (refused) return refused;
    if (!(await selectState(client, placeId, id))) {
      return { status: "not_found" };
    }
    // Before the workflow is locked, as app.delete_entry_list does.
    await holdLists(client, placeId);
    const conflict = await lockVersion(client, "automation", id, version);
    if (conflict) return conflict;
    return work(client, (await selectState(client, placeId, id))!);
  });
}

export type ChangeWorkflowResult = Written<{ status: "changed" } & Told>;

/** Steps that are sent without a position keep the one they have. */
const withPositions = (sent: Workflow, stored: Workflow): Workflow => {
  const positions = new Map(
    stored.steps.map(({ id, position }) => [id, position]),
  );
  return {
    ...sent,
    steps: sent.steps.map((step) => {
      const position = step.position ?? positions.get(step.id);
      return position ? { ...step, position } : step;
    }),
  };
};

/** Changes the name, which counts at once, or the draft. What runs goes on as it is, for whom it does. */
export function changeWorkflow(
  actor: Actor,
  place: WorkflowPlace,
  id: string,
  change: { name?: string; document?: Workflow; version: number },
): Promise<ChangeWorkflowResult> {
  return changing(actor, place, id, change.version, async (client) => {
    const { draft, published } = await selectDocuments(client, id);
    const stored = (draft ?? published)!;
    const document =
      change.document &&
      withPositions(await withHidden(client, change.document, stored), stored);
    await updateWorkflow(client, actor, id, {
      name: change.name,
      draft: document,
    });
    const workflow = (await selectState(client, place.id, id))!;
    return {
      status: "changed" as const,
      ...(await told(client, workflow, document ?? stored)),
    };
  }) as Promise<ChangeWorkflowResult>;
}

export type PublishWorkflowResult =
  | Written<{ status: "published"; workflow: WorkflowState }>
  /** What it lacks, at each step. */
  | { status: "incomplete"; findings: Finding[]; document: Workflow }
  /** What it names cannot be used by the actor. */
  | { status: "unusable"; stepId: string; message: string }
  | { status: "no_draft" };

/**
 * Makes the draft what runs, for the acting account. The first time it is switched on with that, later one that is
 * off stays off.
 */
export async function publishWorkflow(
  actor: Actor,
  place: WorkflowPlace,
  id: string,
  version: number,
): Promise<PublishWorkflowResult> {
  let steps: Workflow["steps"] = [];
  const unusable = ({ field, message }: InvalidAutomation) => ({
    status: "unusable" as const,
    stepId: steps[field === "trigger" ? 0 : 1]!.id,
    message,
  });
  const result = await changing(
    actor,
    place,
    id,
    version,
    async (client, before): Promise<PublishWorkflowResult> => {
      const { draft: document } = await selectDocuments(client, id);
      if (!document) return { status: "no_draft" };
      const findings = checkForPublishing(document, place.kind);
      if (findings.length > 0) {
        return { status: "incomplete", findings, document };
      }
      const active = before.published === null || before.active;
      // The trigger first, as the database expects it.
      const rule = ruleOfWorkflow(document)!;
      steps = workflowOfRule(rule, document).steps;
      const checked = await checkRule(
        client,
        await selectPlace(client, place.id),
        rule,
        { trigger: true, action: true, reach: active },
      );
      if ("status" in checked) return unusable(checked);
      await updateWorkflow(client, actor, id, {
        published: workflowOfRule(checked.ok, document),
        active,
      });
      const workflow = (await selectState(client, place.id, id))!;
      return { status: "published", workflow };
    },
  );
  // The button got another workflow.
  return result.status === "invalid" ? unusable(result) : result;
}

export type SwitchWorkflowResult =
  | Written<{ status: "changed"; workflow: WorkflowState }>
  | { status: "unpublished" }
  | { status: "unusable"; stepId: string; message: string };

/** Switches the published workflow on or off. From then on it acts for the acting account. */
export function switchWorkflow(
  actor: Actor,
  place: WorkflowPlace,
  id: string,
  active: boolean,
  version: number,
): Promise<SwitchWorkflowResult> {
  return changing(
    actor,
    place,
    id,
    version,
    async (client): Promise<SwitchWorkflowResult> => {
      const { published } = await selectDocuments(client, id);
      if (!published) return { status: "unpublished" };
      if (active) {
        // With a token what runs is checked like something new: somebody who may do more can have chosen it.
        const checked = await checkRule(
          client,
          await selectPlace(client, place.id),
          ruleOfWorkflow(published)!,
          { trigger: false, action: actor.tokenId !== undefined, reach: true },
        );
        if ("status" in checked) {
          const at = checked.field === "trigger" ? 0 : 1;
          const stepId = published.steps[at]!.id;
          return { status: "unusable", stepId, message: checked.message };
        }
      }
      await updateWorkflow(client, actor, id, { active });
      const workflow = (await selectState(client, place.id, id))!;
      return { status: "changed", workflow };
    },
  ) as Promise<SwitchWorkflowResult>;
}

/** Puts a workflow into the trash, with its log and versions. */
export const deleteWorkflow = (
  actor: Actor,
  place: WorkflowPlace,
  id: string,
  version: number,
) =>
  changing(actor, place, id, version, async (client) => {
    await trashWorkflow(client, id);
    return { status: "deleted" as const };
  }) as Promise<Written<{ status: "deleted" }>>;

export type RestoreWorkflowResult =
  | { status: "restored"; workflow: WorkflowState }
  | WriteRefusal
  | { status: "limit_reached" | "button_taken" };

/** Brings a workflow back as it was but switched off: whoever switches it on is the one it acts for. */
export async function restoreWorkflow(
  actor: Actor,
  { kind, id: placeId }: WorkflowPlace,
  id: string,
): Promise<RestoreWorkflowResult> {
  const result = await writingWorkflow<RestoreWorkflowResult>(
    actor,
    async (client) => {
      const refused = await refuseWorkflows(client, kind, placeId, "write");
      if (refused) return refused;
      if (!isId(id)) return { status: "not_found" };
      const isTrashed = await withWorkflowTrash(client, () =>
        client.query(
          "SELECT 1 FROM automation WHERE id = $1 AND place_id = $2 AND deleted_at IS NOT NULL FOR UPDATE",
          [id, placeId],
        ),
      );
      if (isTrashed.rowCount !== 1) return { status: "not_found" };
      if (await isFull(client, placeId)) return { status: "limit_reached" };
      await withWorkflowTrash(client, () =>
        client.query("UPDATE automation SET deleted_at = NULL WHERE id = $1", [
          id,
        ]),
      );
      const workflow = (await selectState(client, placeId, id))!;
      return { status: "restored", workflow };
    },
  );
  return result.status === "invalid" ? { status: "button_taken" } : result;
}
