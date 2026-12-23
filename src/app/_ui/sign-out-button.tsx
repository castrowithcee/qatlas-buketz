"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth/client";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { Button } from "./button";
import { forgetAccount, hasUnsavedPages } from "./open-pages";
import { Sheet } from "./sheet";
import { dropUnsent } from "./use-save";

export function SignOutButton({ accountId }: { accountId: string }) {
  const [busy, setBusy] = useState(false);
  const [isAsking, setAsking] = useState(false);

  async function signOut() {
    setAsking(false);
    setBusy(true);
    await authClient.signOut();
    dropUnsent();
    await forgetAccount(accountId);
    // Full navigation, so that no client state of this account stays in memory.
    window.location.assign(SIGN_IN_PATH);
  }

  return (
    <>
      <Button
        disabled={busy}
        onClick={async () => {
          if (await hasUnsavedPages(accountId)) setAsking(true);
          else await signOut();
        }}
      >
        Abmelden
      </Button>
      {isAsking && (
        <Sheet
          title="Trotzdem abmelden?"
          onClose={() => setAsking(false)}
          footer={
            <>
              <Button onClick={() => setAsking(false)}>Abbrechen</Button>
              <Button look="danger" onClick={signOut}>
                Abmelden und Text löschen
              </Button>
            </>
          }
        >
          <p>
            Auf diesem Gerät liegt Text aus Seiten, der noch nicht gespeichert
            ist. Beim Abmelden wird er gelöscht. Öffne die Seite mit Verbindung
            noch einmal, dann wird er gespeichert.
          </p>
        </Sheet>
      )}
    </>
  );
}
