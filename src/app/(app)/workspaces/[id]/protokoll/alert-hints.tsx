"use client";

import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { CheckButton, CheckMessage, useCheck } from "./alert-check";
import type { AlertHint } from "./alert-data";

/** Much that was deleted, moved or exported and that no owner has checked. */
export function AlertHints({
  workspaceId,
  hints,
  more,
}: {
  workspaceId: string;
  hints: AlertHint[];
  /** Open ones that are not named. */
  more: number;
}) {
  const { busy, message, check } = useCheck(workspaceId);
  return (
    // Without anything it takes no room among its neighbours.
    <div
      className={
        hints.length === 0 && !message ? "sr-only" : "flex flex-col gap-2"
      }
    >
      <CheckMessage text={message} />
      {hints.length > 0 && (
        <section
          aria-label="Auffälliges"
          className="bg-notice-soft rounded-box"
        >
          <ul className="divide-rule divide-y">
            {hints.map((hint) => (
              // On a phone the whole row leads to the line, where it is checked.
              <li
                key={hint.id}
                className="relative flex items-start gap-3 py-2.5 pr-2.5 pl-3.5 md:items-center"
              >
                <Icon
                  name="warning"
                  className="text-notice size-4 shrink-0 max-md:mt-0.5"
                />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 basis-40 text-sm break-words">
                    <b className="block font-semibold">{hint.what}</b>
                    <span className="text-muted block text-[0.8125rem]">
                      {hint.when}
                    </span>
                  </span>
                  <span className="flex gap-2 max-md:hidden">
                    <Link
                      prefetch={false}
                      className={buttonClass()}
                      href={hint.href}
                    >
                      Ansehen
                    </Link>
                    <CheckButton
                      look="quiet"
                      busy={busy}
                      onClick={() => void check(hint)}
                    />
                  </span>
                </span>
                <Link
                  prefetch={false}
                  href={hint.href}
                  aria-label={`Im Protokoll ansehen: ${hint.what}`}
                  className="self-center after:absolute after:inset-0 md:hidden"
                >
                  <Icon
                    name="chevron"
                    className="text-muted size-4 -rotate-90"
                  />
                </Link>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <p className="border-rule text-muted border-t px-3.5 py-2 text-[0.8125rem]">
              {more === 1
                ? "1 weiterer auffälliger Vorgang ist noch nicht geprüft. Er steht im Protokoll."
                : `${more} weitere auffällige Vorgänge sind noch nicht geprüft. Sie stehen im Protokoll.`}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
