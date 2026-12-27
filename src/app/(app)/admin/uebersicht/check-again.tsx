"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/app/_ui/button";

/** Loads the page again. The checks remember their result for ten seconds. */
export function CheckAgain() {
  const router = useRouter();
  const [isChecking, startTransition] = useTransition();
  return (
    <Button
      compact
      icon="restore"
      // Not disabled while it waits: that would lose the focus.
      aria-busy={isChecking}
      className="aria-busy:opacity-60 noscript:hidden"
      onClick={() => {
        if (!isChecking) startTransition(() => router.refresh());
      }}
    >
      Erneut prüfen
    </Button>
  );
}
