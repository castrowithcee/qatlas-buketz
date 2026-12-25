import { withPublicPool, query } from "@/lib/db";
import { knownSymbol } from "@/lib/symbols/library";

/** All that an app tells to somebody who is not signed in. */
export type AppLook = {
  name: string;
  /** A name of the library of symbols. */
  icon: string | null;
  /** #rrggbb. */
  color: string | null;
};

/**
 * What the sign-in at the address of an app shows. Null and nothing more for every other one: without an app, deleted,
 * not published, in a personal area, or switched off by those who manage it.
 */
export async function readAppSignIn(address: string): Promise<AppLook | null> {
  const { rows } = await withPublicPool(() =>
    query<AppLook>("SELECT name, icon, color FROM app.app_sign_in($1)", [
      address,
    ]),
  );
  const look = rows[0];
  return look
    ? { name: look.name, icon: knownSymbol(look.icon), color: look.color }
    : null;
}
