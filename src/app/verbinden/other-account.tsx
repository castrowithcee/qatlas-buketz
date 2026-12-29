"use client";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { Button } from "../_ui/button";
import { useSignOut } from "../_ui/sign-out-button";

/** Signs out and comes back to the same request with another account. */
export function OtherAccount({
  accountId,
  query,
}: {
  accountId: string;
  query: string;
}) {
  const { busy, signOut, dialog } = useSignOut(
    accountId,
    `${SIGN_IN_PATH}?${query}`,
  );
  return (
    <>
      <Button
        look="quiet"
        className="-ml-3 self-start text-sm underline"
        disabled={busy}
        onClick={signOut}
      >
        Mit anderem Konto anmelden
      </Button>
      {dialog}
    </>
  );
}
