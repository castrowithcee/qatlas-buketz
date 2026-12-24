import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { instant } from "@/lib/tasks/sql";
import {
  INSPECTION_NOTICE_MAX_LENGTH,
  INSPECTION_RULES,
  type InspectionRule,
  type InspectionRules,
} from "./rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = [...Object.keys(INSPECTION_RULES), "notice"];

export type InspectionSettings = {
  /** What counts at this moment. */
  rules: InspectionRules;
  /** What gets looser and when, ISO 8601 in UTC. Setting the current value takes it back. */
  waiting: { rule: InspectionRule; value: string; appliesAt: string }[];
};

/** For every member, as anybody may know what counts. Null without a membership and for a token. */
export function getInspectionSettings(
  actor: Actor,
  workspaceId: string,
): Promise<InspectionSettings | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      rule: string;
      value: string;
      next: string | null;
      appliesAt: string | null;
    }>(
      `SELECT k AS rule, app.inspection_rule($1, k) AS value, s.next_value AS next,
              ${instant("s.next_at")} AS "appliesAt"
         FROM unnest($2::text[]) k
         LEFT JOIN inspection_setting s ON s.workspace_id = $1 AND s.key = k AND s.next_at > now()
        WHERE $1 IN (SELECT app.workspaces_in_person())`,
      [workspaceId, KEYS],
    );
    if (rows.length === 0) return null;
    return {
      rules: Object.fromEntries(
        rows.map(({ rule, value }) => [rule, value]),
      ) as InspectionRules,
      waiting: rows.flatMap(({ rule, next, appliesAt }) =>
        next === null || appliesAt === null
          ? []
          : [{ rule: rule as InspectionRule, value: next, appliesAt }],
      ),
    };
  });
}

const isValid = ([rule, value]: [string, unknown]): boolean =>
  typeof value === "string" &&
  (rule === "notice"
    ? value.length <= INSPECTION_NOTICE_MAX_LENGTH
    : Object.hasOwn(INSPECTION_RULES, rule) &&
      (INSPECTION_RULES[rule as InspectionRule] as readonly string[]).includes(
        value,
      ));

/**
 * Changes some of the rules. Only an owner in person with a confirmed TOTP. A stricter value counts at
 * once and, when nobody may get in any more, ends what is open. A looser one waits and all members with
 * a personal area hear of it. The value that counts now takes a waiting one back.
 */
export function changeInspectionSettings(
  actor: Actor,
  workspaceId: string,
  change: Partial<InspectionRules>,
): Promise<{ status: "changed" | "invalid" | AdministrationDenied }> {
  const entries = Object.entries(change);
  if (!entries.every(isValid)) return Promise.resolve({ status: "invalid" });
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "places.manage",
    );
    if (denied || actor.tokenId !== undefined) {
      return { status: denied ?? ("forbidden" as const) };
    }
    for (const [rule, value] of entries) {
      const { rows } = await client.query<{ outcome: string }>(
        "SELECT app.change_inspection_rule($1, $2, $3) AS outcome",
        [workspaceId, rule, rule === "notice" ? value.trim() : value],
      );
      // The right was lost after the check, so nothing of the change stands.
      if (rows[0]!.outcome === "forbidden") return { status: "forbidden" };
    }
    return { status: "changed" as const };
  });
}
