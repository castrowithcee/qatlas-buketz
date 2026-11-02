"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth/client";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="border-line rounded-md border px-4"
      onClick={async () => {
        setBusy(true);
        await authClient.signOut();
        // Full navigation, so that no client state of this account stays in memory.
        window.location.assign(SIGN_IN_PATH);
      }}
    >
      Abmelden
    </button>
  );
}
