import type { AppSignInPage } from "./schema";

/** The rest of the sign-in of an app, apart from the schema so that the interface can load it alone. */

/** Of the file behind it, which everybody who opens the address loads. As in app.sign_in_picture. */
export const MAX_SIGN_IN_PICTURE_BYTES = 1_000_000;
export const SIGN_IN_PICTURE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

/** As long as nothing is set. */
export const PLAIN_SIGN_IN: AppSignInPage = {
  layout: "center",
  background: { kind: "color" },
  showsSymbol: true,
};
