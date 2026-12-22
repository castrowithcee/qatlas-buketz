"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth/client";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { Button } from "./button";
import { dropUnsent } from "./use-save";

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signOut();
        dropUnsent();
        // Full navigation, so that no client state of this account stays in memory.
        window.location.assign(SIGN_IN_PATH);
      }}
    >
      Abmelden
    </Button>
  );
}
