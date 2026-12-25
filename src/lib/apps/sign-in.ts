import { withPublicPool, query } from "@/lib/db";
import type { SharedDownload } from "@/lib/shares/files";
import { getStorage } from "@/lib/storage";
import { knownSymbol } from "@/lib/symbols/library";
import type { AppSignInPage } from "./format";

/** What everybody who opens the app knows of it as well. */
export type AppLook = {
  name: string;
  /** A name of the library of symbols. */
  icon: string | null;
  /** #rrggbb. */
  color: string | null;
};
/** How the sign-in looks as it was published. Of a picture only that there is one, see readAppSignInPicture. */
export type ShownSignInPage = Omit<AppSignInPage, "background"> & {
  background:
    Exclude<AppSignInPage["background"], { kind: "file" }> | { kind: "file" };
};
/** All that an app tells to somebody who is not signed in. */
export type AppSignIn = AppLook & {
  /** Null while nothing was set. */
  page: ShownSignInPage | null;
};

/**
 * What the sign-in at the address of an app shows. Null and nothing more for every other one: without an app, deleted,
 * not published, in a personal area, or switched off by those who manage it.
 */
export async function readAppSignIn(
  address: string,
): Promise<AppSignIn | null> {
  const { rows } = await withPublicPool(() =>
    query<AppSignIn>(
      "SELECT name, icon, color, page FROM app.app_sign_in($1)",
      [address],
    ),
  );
  const found = rows[0];
  return found
    ? {
        name: found.name,
        icon: knownSymbol(found.icon),
        color: found.color,
        page: found.page,
      }
    : null;
}

/** The picture behind that sign-in. Null for none, whatever the reason. */
export async function readAppSignInPicture(
  address: string,
): Promise<Omit<SharedDownload, "name"> | null> {
  const { rows } = await withPublicPool(() =>
    query<
      Pick<SharedDownload, "contentType" | "size" | "sha256"> & {
        storageKey: string;
      }
    >(
      `SELECT content_type AS "contentType", size::double precision AS size, sha256, storage_key AS "storageKey"
         FROM app.app_sign_in_picture($1)`,
      [address],
    ),
  );
  if (!rows[0]) return null;
  const { storageKey, ...told } = rows[0];
  return { ...told, open: (range) => getStorage().read(storageKey, range) };
}
