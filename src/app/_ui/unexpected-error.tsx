"use client";

import { HOME_PATH } from "@/lib/auth/routes";
import { Button, buttonClass } from "./button";

export const errorTitle = "Etwas ist schiefgelaufen";

/** What Next.js hands to an error page. */
export type ErrorPageProps = { error: unknown; retry: () => void };

/** Shows nothing of the error but its number in the log: its message may hold content. */
export function ErrorText({ error, retry }: ErrorPageProps) {
  const digest = error instanceof Error && "digest" in error && error.digest;
  return (
    <>
      <div role="alert" className="flex flex-col gap-2">
        <p>
          Ein unerwarteter Fehler ist aufgetreten. Bitte versuche es gleich noch
          einmal.
        </p>
        {typeof digest === "string" && (
          <p className="text-muted text-sm wrap-anywhere">Kennung: {digest}</p>
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button look="primary" onClick={() => retry()}>
          Erneut versuchen
        </Button>
        {/* A full load on purpose: it leaves behind whatever failed here. */}
        <a href={HOME_PATH} className={buttonClass()}>
          Zur Startseite
        </a>
      </div>
    </>
  );
}
