"use client";

import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";

export function OlderButton({
  list,
  children,
}: {
  list: {
    more: boolean;
    busy: boolean;
    failed: boolean;
    loadOlder: () => void;
  };
  children: string;
}) {
  if (!list.more) return null;
  return (
    <div className="flex flex-col items-start gap-2 noscript:hidden">
      {list.failed && (
        <Notice tone="error">
          Das Laden ist fehlgeschlagen. Lade die Seite neu und versuche es
          erneut.
        </Notice>
      )}
      <Button onClick={list.loadOlder} disabled={list.busy}>
        {children}
      </Button>
    </div>
  );
}
