import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";

/**
 * Who has access from outside right now: guests of the workspace, public links and open invitations. Exact, never
 * calculated ahead. Needs usage.view and a confirmed TOTP, see app.read_external_access.
 */
export type ExternalAccess = {
  /** Members with the predefined role guest. */
  externalAccounts: number;
  /** Null without members.manage. */
  externalNames: string[] | null;
  /**
   * Published pages and teamspaces, public apps and unexpired guest links of boards, in places the actor sees. Not
   * those that rest because the workspace allows none.
   */
  publicLinks: {
    id: string;
    kind: "page" | "teamspace" | "app" | "board";
    name: string;
  }[];
  /** Neither accepted nor expired. Null without members.manage. */
  openInvitations: number | null;
  /** Whether the actor has the page that lists and ends public links: an owner in person. */
  endsPublicLinks: boolean;
};

export function getExternalAccess(
  actor: Actor,
  workspaceId: string,
): Promise<
  { status: "ok"; access: ExternalAccess } | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "usage.view",
    );
    if (denied) return { status: denied };
    const { rows } = await client.query<{ access: ExternalAccess }>(
      "SELECT app.read_external_access($1) AS access",
      [workspaceId],
    );
    return { status: "ok" as const, access: rows[0]!.access };
  });
}
