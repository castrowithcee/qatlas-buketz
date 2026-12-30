"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth/client";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { clearAppBadge } from "./app-badge";
import { Button } from "./button";
import { forgetAccount, hasUnsavedPages } from "./open-pages";
import { endPushSubscription } from "./push-device";
import { Sheet } from "./sheet";
import { dropUnsent } from "./use-save";

/** Signing out, with the question in front if unsaved text of pages lies on this device. */
export function useSignOut(accountId: string, signInPath = SIGN_IN_PATH) {
  const [busy, setBusy] = useState(false);
  const [isAsking, setAsking] = useState(false);

  async function proceed() {
    setAsking(false);
    setBusy(true);
    // Beside the sign-out, which neither waits long for it nor fails with it.
    const ended = endPushSubscription();
    await authClient.signOut();
    clearAppBadge();
    dropUnsent();
    await forgetAccount(accountId);
    await Promise.race([ended, new Promise((done) => setTimeout(done, 1000))]);
    // Full navigation, so that no client state of this account stays in memory.
    window.location.assign(signInPath);
  }

  return {
    busy,
    async signOut() {
      if (await hasUnsavedPages(accountId)) setAsking(true);
      else await proceed();
    },
    dialog: isAsking && (
      <Sheet
        title="Trotzdem abmelden?"
        onClose={() => setAsking(false)}
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Abbrechen</Button>
            <Button look="danger" onClick={proceed}>
              Abmelden und Text löschen
            </Button>
          </>
        }
      >
        <p>
          Auf diesem Gerät liegt Text aus Seiten oder Beschreibungen von
          Aufgaben, der noch nicht gespeichert ist. Beim Abmelden wird er
          gelöscht. Öffne die Seite oder Aufgabe mit Verbindung noch einmal,
          dann wird er gespeichert.
        </p>
      </Sheet>
    ),
  };
}

export function SignOutButton({ accountId }: { accountId: string }) {
  const { busy, signOut, dialog } = useSignOut(accountId);
  return (
    <>
      <Button disabled={busy} onClick={signOut}>
        Abmelden
      </Button>
      {dialog}
    </>
  );
}
