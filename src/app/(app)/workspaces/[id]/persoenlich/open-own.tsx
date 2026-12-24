"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/app/_ui/button";
import { openPersonalAction } from "./actions";

/** Opens the own area as soon as the page is shown; without JavaScript by its button. */
export function OpenOwn({ workspaceId }: { workspaceId: string }) {
  const form = useRef<HTMLFormElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    form.current!.requestSubmit();
  }, []);
  return (
    <form ref={form} action={openPersonalAction}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Button type="submit" look="primary">
        Bereich öffnen
      </Button>
    </form>
  );
}
