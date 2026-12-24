"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, buttonClass } from "../button";
import { Chip } from "../chip";
import { Sheet } from "../sheet";
import type { AreaRulesText } from "./area-rules-data";

const TITLE = "Was gilt hier?";

export function RulesText({
  sentences,
  notice,
}: Pick<AreaRulesText, "sentences" | "notice">) {
  return (
    <div className="flex flex-col gap-2.5 text-sm wrap-anywhere">
      {sentences.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {notice && <p className="whitespace-pre-line">{notice}</p>}
    </div>
  );
}

/** Opens what counts in a personal area or a project in it. */
export function AreaRules({
  rules,
  compact = false,
}: {
  rules: AreaRulesText;
  /** In a head, where there is only room for a sign. A phone has the mark of the place for it. */
  compact?: boolean;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      {compact ? (
        <>
          <span className="shrink-0 max-md:hidden">
            <Button
              look="quiet"
              icon="info"
              label={TITLE}
              onClick={() => setOpen(true)}
            />
          </span>
          <button
            type="button"
            aria-label={`Persönlich, ${TITLE}`}
            onClick={() => setOpen(true)}
            className="min-h-target inline-flex shrink-0 items-center md:hidden"
          >
            <Chip>Persönlich</Chip>
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="hover:text-fg min-h-target underline"
        >
          {TITLE}
        </button>
      )}
      {isOpen && (
        <Sheet
          title={TITLE}
          onClose={() => setOpen(false)}
          footer={
            <>
              {rules.logHref && (
                <Link href={rules.logHref} className={buttonClass()}>
                  Protokoll
                </Link>
              )}
              <Button look="primary" onClick={() => setOpen(false)}>
                Schließen
              </Button>
            </>
          }
        >
          <RulesText {...rules} />
        </Sheet>
      )}
    </>
  );
}
