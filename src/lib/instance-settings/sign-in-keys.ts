import type { Actor } from "@/lib/auth/actor";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import {
  checkTurnstileKeys,
  tellTurnstileKeys,
  type TurnstileInput,
  type TurnstileKeysInfo,
  type WrongTurnstileKeys,
} from "@/lib/bot-protection";
import { changeInstanceSetting, readInstanceSetting } from ".";

/**
 * The keys of Cloudflare Turnstile for the sign-in of Qatlas One itself. With them it protects that sign-in, without them
 * ALTCHA does. The sign-ins of apps have those of their workspace, see src/lib/workspaces/bot-protection.ts.
 */

const KEY = "sign_in.turnstile";
const PURPOSE = "turnstile-keys instance";

/** As app.is_account_admin, which decides on every change. */
async function isAdmin({ accountId, tokenId }: Actor): Promise<boolean> {
  if (tokenId !== undefined) return false;
  const { admin, totp } = await getInstanceAdminStatus(accountId);
  return admin && totp;
}

/** version goes along with a change. Null while nothing is stored. */
export async function getSignInKeys(
  actor: Actor,
): Promise<
  | ({ status: "ok"; version: string | null } & TurnstileKeysInfo)
  | { status: "forbidden" }
> {
  if (!(await isAdmin(actor))) return { status: "forbidden" };
  const { value, version } = await readInstanceSetting(KEY);
  const keys = value && { siteKey: value.siteKey, isTest: value.isTest };
  return { status: "ok", version, ...tellTurnstileKeys(PURPOSE, keys) };
}

export type SaveSignInKeysResult =
  /** isTest: those that Cloudflare gives everybody for tests. They are kept, but stop nobody. */
  | { status: "saved"; isTest: boolean }
  | WrongTurnstileKeys
  /** conflict: changed by somebody else since version was read. */
  | { status: "conflict" | "forbidden" };

/** Keeps the keys only when Cloudflare knows the token with them. */
export async function saveSignInKeys(
  actor: Actor,
  input: TurnstileInput,
  version: string | null,
): Promise<SaveSignInKeysResult> {
  if (!(await isAdmin(actor))) return { status: "forbidden" };
  const checked = await checkTurnstileKeys(PURPOSE, input);
  if (checked.status !== "ok") return checked;
  const { status } = await changeInstanceSetting(
    actor,
    KEY,
    checked.keys,
    version,
  );
  return status === "changed"
    ? { status: "saved", isTest: checked.keys.isTest }
    : { status: status === "conflict" ? "conflict" : "forbidden" };
}

export async function removeSignInKeys(
  actor: Actor,
  version: string | null,
): Promise<{ status: "removed" | "conflict" | "forbidden" }> {
  if (!(await isAdmin(actor))) return { status: "forbidden" };
  const { status } = await changeInstanceSetting(actor, KEY, null, version);
  if (status === "changed") return { status: "removed" };
  return { status: status === "conflict" ? "conflict" : "forbidden" };
}
