"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { inspectionPath } from "@/lib/auth/routes";
import type { InspectionBar } from "@/lib/inspection/text";
import { Button, buttonClass } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
import {
  answerInspectionAction,
  endInspectionAction,
  type InspectionAnswer,
} from "./actions";

const LABELS = {
  end: "Zugriff beenden",
  withdraw: "Zurückziehen",
  agree: "Zustimmen",
  decline: "Ablehnen",
} as const;

/** The look of one line about an inspection, here and above what it shows. */
export function BarLine({
  isWaiting = false,
  title,
  detail,
  children,
}: {
  isWaiting?: boolean;
  title: string;
  detail: string;
  /** What can be done. */
  children?: ReactNode;
}) {
  return (
    <div className="bg-notice-soft flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-2 text-sm md:px-6">
      <span className="flex min-w-0 flex-[1_1_16rem] items-center gap-2.5">
        <Icon
          name={isWaiting ? "clock" : "lockOpen"}
          className="text-notice size-4 shrink-0"
        />
        <span className="flex min-w-0 flex-col">
          <b className="font-semibold wrap-anywhere">{title}</b>
          {/* Whoever has to answer reads all of the reason. */}
          <span
            className={`text-[0.8125rem] wrap-anywhere ${isWaiting ? "whitespace-pre-line" : "line-clamp-2"}`}
          >
            {detail}
          </span>
        </span>
      </span>
      {children && <span className="flex flex-wrap gap-2">{children}</span>}
    </div>
  );
}

/** What is open or waits for an answer in a workspace, for everybody with the right. */
export function InspectionBars({
  workspaceId,
  bars,
}: {
  workspaceId: string;
  bars: InspectionBar[];
}) {
  const [answer, setAnswer] = useState<InspectionAnswer | null>(null);
  const [isBusy, setBusy] = useState(false);

  async function run(id: string, action: keyof typeof LABELS) {
    if (isBusy) return;
    setBusy(true);
    setAnswer(null);
    const sent =
      action === "agree" || action === "decline"
        ? answerInspectionAction(id, action === "agree")
        : endInspectionAction(id);
    setAnswer(
      await sent.catch(() => ({
        tone: "error" as const,
        message: "Das hat nicht geklappt. Versuche es noch einmal.",
      })),
    );
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {bars.length > 0 && (
        <ul
          aria-label="Zugriffe auf persönliche Bereiche"
          className="rounded-box divide-line divide-y overflow-hidden"
        >
          {bars.map(({ id, isWaiting, title, detail, isOwnOpen, actions }) => (
            <li key={id}>
              <BarLine isWaiting={isWaiting} title={title} detail={detail}>
                {isOwnOpen && (
                  <Link
                    href={inspectionPath(workspaceId, id)}
                    // Loading it is noted as opening it.
                    prefetch={false}
                    className={buttonClass()}
                  >
                    Ansehen
                  </Link>
                )}
                {actions.map((action) => (
                  <Button
                    key={action}
                    aria-disabled={isBusy}
                    onClick={() => void run(id, action)}
                  >
                    {LABELS[action]}
                  </Button>
                ))}
              </BarLine>
            </li>
          ))}
        </ul>
      )}
      {answer && <Notice tone={answer.tone}>{answer.message}</Notice>}
    </div>
  );
}
