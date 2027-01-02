"use client";

import { Avatar } from "@/app/_ui/actor";
import Link from "next/link";
import { useState } from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { Segmented } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import {
  extendFormerAreaAction,
  type InspectionAnswer,
} from "@/app/_ui/inspection/actions";
import type { Opening } from "@/app/_ui/inspection/data";
import { OpenAreaSheet } from "@/app/_ui/inspection/open-area";
import { inspectionPath } from "@/lib/auth/routes";
import type { FormerArea } from "@/lib/personal";
import {
  DEPARTURE_DAYS,
  type DepartureDays,
} from "@/lib/personal/departure-rules";

const DAY = 24 * 60 * 60 * 1000;

/** The areas of those who have left, for owners. */
export function FormerAreas({
  workspaceId,
  areas,
  opening,
  timeZone,
}: {
  workspaceId: string;
  areas: FormerArea[];
  /** Null for whoever may not look into an area. */
  opening: Opening | null;
  timeZone: string;
}) {
  const [extended, setExtended] = useState<FormerArea | null>(null);
  const [opened, setOpened] = useState<FormerArea | null>(null);
  const [notice, setNotice] = useState<InspectionAnswer | null>(null);
  const day = (at: string | number) =>
    new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone }).format(
      new Date(at),
    );
  const nameOf = ({ member, leftAt }: FormerArea) =>
    `${member.name} (ausgeschieden am ${day(leftAt)})`;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Ausgeschiedene Mitglieder</h2>
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      <ul className="divide-rule border-rule divide-y border-y text-sm">
        {areas.map((area) => {
          const running = opening?.open[area.member.id];
          return (
            <li
              key={area.areaId}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
            >
              <span className="flex min-w-0 flex-[1_1_14rem] flex-col wrap-anywhere">
                <b className="flex items-center gap-2 font-semibold">
                  <Avatar name={area.member.name} id={area.member.id} />
                  <span className="min-w-0">{area.member.name}</span>
                </b>
                <span className="text-muted text-[0.8125rem]">
                  {`Ausgeschieden am ${day(area.leftAt)}. Wird am ${day(area.deletesAt)} gelöscht.`}
                </span>
              </span>
              {area.isDeleting ? (
                <span className="text-muted">Wird gelöscht</span>
              ) : (
                <span className="flex flex-wrap gap-2 noscript:hidden">
                  {running ? (
                    <Link
                      prefetch={false}
                      href={inspectionPath(workspaceId, running)}
                      className={buttonClass()}
                    >
                      Ansehen
                    </Link>
                  ) : (
                    opening && (
                      <Button
                        aria-label={`Öffnen: ${nameOf(area)}`}
                        onClick={() => setOpened(area)}
                      >
                        Öffnen
                      </Button>
                    )
                  )}
                  <Button
                    aria-label={`Verlängern: ${nameOf(area)}`}
                    onClick={() => {
                      setNotice(null);
                      setExtended(area);
                    }}
                  >
                    Verlängern
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {extended && (
        <ExtendSheet
          workspaceId={workspaceId}
          area={extended}
          name={nameOf(extended)}
          day={day}
          onClose={() => setExtended(null)}
          onDone={setNotice}
        />
      )}
      {opening && opened && (
        <OpenAreaSheet
          opening={opening}
          member={{
            id: opened.member.id,
            name: opened.member.name,
            leftAt: opened.leftAt,
          }}
          onClose={() => setOpened(null)}
          onAnswer={setNotice}
        />
      )}
    </section>
  );
}

function ExtendSheet({
  workspaceId,
  area: { areaId, deletesAt },
  name,
  day,
  onClose,
  onDone,
}: {
  workspaceId: string;
  area: FormerArea;
  name: string;
  day: (at: number) => string;
  onClose: () => void;
  onDone: (answer: InspectionAnswer) => void;
}) {
  const [days, setDays] = useState<`${DepartureDays}`>("30");
  const [error, setError] = useState<string>();

  async function send() {
    setError(undefined);
    const answer = await extendFormerAreaAction(
      workspaceId,
      areaId,
      Number(days) as DepartureDays,
    ).catch(() => ({
      tone: "error" as const,
      message: "Das hat nicht geklappt. Versuche es noch einmal.",
    }));
    if (answer.tone === "error") return setError(answer.message);
    onDone(answer);
    onClose();
  }

  return (
    <FormSheet
      title="Frist verlängern"
      submit="Verlängern"
      error={error}
      onSend={send}
      onClose={onClose}
    >
      <p className="wrap-anywhere">{name}</p>
      <Segmented
        label="Um wie lange"
        name="days"
        options={DEPARTURE_DAYS.map((one) => ({
          id: `${one}` as const,
          label: <span className="whitespace-nowrap">{`${one} Tage`}</span>,
        }))}
        value={days}
        onChange={setDays}
      />
      <p role="status">
        {`Der Bereich wird dann am ${day(Date.parse(deletesAt) + Number(days) * DAY)} gelöscht.`}
      </p>
    </FormSheet>
  );
}
