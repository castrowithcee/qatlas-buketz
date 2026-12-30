import { query, withActingAccount, withSharedTransaction } from "@/lib/db";
import { discardCopies, type FileCopy } from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import {
  builtInTemplateId,
  copiesOf,
  createFromTemplate,
  createPlace,
  prepareFromTemplate,
  preparePlace,
  type PreparedPlace,
} from "@/lib/templates";
import { BUILT_INS } from "@/lib/templates/built-in";
import { BUILT_IN_SETS, type SetEntry } from "@/lib/templates/built-in/sets";
import type { BeginOrder } from "./begin";
import type { WorkspaceBeginFailure, WorkspaceSet } from "./begin-rules";

/**
 * Makes everything that a workspace begins with, as new work of the owner in the order. All of it and the end of the
 * order are one transaction, so that a repeated attempt makes nothing twice and a failed one leaves nothing behind.
 */

/** One attempt. Nothing for an order that has ended. */
export async function runWorkspaceBegin(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const order = payload as BeginOrder;
  const fail = (reason: WorkspaceBeginFailure) =>
    query("SELECT app.fail_workspace_begin($1, $2)", [order.orderId, reason]);
  try {
    const entries = await selectEntries(order);
    // Also when the account is no owner any more.
    if (!entries) await fail("internal");
    else if (entries.length === 0) await fail("templates_off");
    else {
      await makeEntries(order, entries);
      // Only counts for an order that still waits, because the account has just ceased to be an owner.
      await fail("internal");
    }
  } catch (error) {
    if (!lastAttempt) throw error;
    await fail("internal");
    // Not as a failed job, of which the instance admin would hear. Only the owners do.
    log("error", "beginning of a workspace not made", errorFields(error));
  }
}

/** What to make, without what the workspace has switched off and what would go into that. Null for an ended order. */
function selectEntries({
  actor,
  workspaceId,
  orderId,
}: BeginOrder): Promise<SetEntry[] | null> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ set: WorkspaceSet; off: string[] }>(
      `SELECT b.template_set AS set,
              ARRAY(SELECT o.template_id::text FROM built_in_template_off o WHERE o.workspace_id = b.workspace_id) AS off
         FROM workspace_begin b WHERE b.workspace_id = $1 AND b.order_id = $2 AND b.status = 'pending'`,
      [workspaceId, orderId],
    );
    if (!rows[0]) return null;
    const { set, off } = rows[0];
    return BUILT_IN_SETS[set].filter(
      ({ id, into }) => !off.includes(id) && !(into && off.includes(into)),
    );
  });
}

export async function makeEntries(
  { actor, workspaceId, orderId }: BeginOrder,
  entries: SetEntry[],
): Promise<void> {
  const copies: FileCopy[] = [];
  const places = new Map<string, PreparedPlace>();
  const templateId = (id: string) => builtInTemplateId(workspaceId, { id });
  try {
    for (const { id, into } of entries) {
      if (into) continue;
      const { name } = BUILT_INS.find((it) => it.id === id)!;
      const prepared = expectStatus(
        "prepared",
        await preparePlace(actor, templateId(id), name),
      );
      copies.push(...copiesOf(prepared));
      places.set(id, prepared);
    }
    await withSharedTransaction(actor, async (client) => {
      const { rows } = await client.query<{ isMine: boolean }>(
        `SELECT app.finish_workspace_begin($1, $2) AS "isMine"`,
        [workspaceId, orderId],
      );
      if (!rows[0]!.isMine) return;
      for (const { id, into } of entries) {
        if (!into) {
          expectStatus("created", await createPlace(actor, places.get(id)!));
          continue;
        }
        const target = places.get(into)!;
        // See sets.test.ts.
        if (target.kind === "base") throw new Error("A base takes no contents");
        // Not in front of the transaction like the places: it goes into one that is only there now.
        const prepared = expectStatus(
          "prepared",
          await prepareFromTemplate(actor, templateId(id), {
            place: { kind: target.kind, id: target.place.id },
            parentId: null,
          }),
        );
        copies.push(...copiesOf(prepared));
        expectStatus("created", await createFromTemplate(actor, prepared));
      }
    });
  } finally {
    await discardCopies(actor, copies);
  }
}

/** Throws at anything else, which takes back the whole transaction. */
function expectStatus<S extends string, T extends { status: string }>(
  status: S,
  result: T,
): Extract<T, { status: S }> {
  if (result.status !== status) {
    throw new Error(`A template was not made: ${result.status}`);
  }
  return result as Extract<T, { status: S }>;
}
