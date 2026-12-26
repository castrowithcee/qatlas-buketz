/** What a sign-in with a password says besides, against bots. Safe for the browser. */

/** The code of the answer, with status 403, that asks for a proof. It comes before anything is checked. */
export const BOT_PROOF_REQUIRED = "BOT_PROOF_REQUIRED";

/** Goes along with the address and the password. */
export type SignInProof = {
  /** Of the challenge from SIGN_IN_PROTECTION_PATH. */
  botProof?: string;
  /** Below /a/, of the app whose sign-in it is. The challenge has to be of the same. */
  app?: string;
};
