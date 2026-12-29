"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { INSPECTION_REASON_MAX_LENGTH } from "@/lib/inspection/rules";
import { addDays } from "@/lib/tasks/calendar-days";
import { Button } from "../button";
import { Select } from "../choice";
import { DateField } from "../date-field";
import { TextArea } from "../form";
import { FormSheet } from "../form-sheet";
import { pickedName } from "../picked-people";
import {
  approversAction,
  startInspectionAction,
  type InspectionAnswer,
} from "./actions";
import type { Opening } from "./data";

type Person = { id: string; name: string };
/** leftAt: set for who has left the workspace and left the area behind. */
type Member = Person & { leftAt?: string | null };

const RADIO = "accent-accent size-5 min-h-0 min-w-0 shrink-0";
const DAYS = 7;

/** When the member hears of it. */
function toldText({ name, leftAt }: Member, opening: Opening): string {
  if (leftAt) {
    return "Wer ausgeschieden ist, erfährt davon erst bei einer Rückkehr. Der Zugriff steht im Protokoll.";
  }
  const when = opening.tellsAfterEnd
    ? "nach dem Ende, spätestens nach 30 Tagen,"
    : opening.asksSecondPerson
      ? "mit der Zustimmung"
      : "sofort";
  return `${name} bekommt ${when} einen Hinweis mit deiner Begründung. Der Zugriff steht im Protokoll.`;
}

/** Asks for the reason and the time, and then opens the personal area of the member. */
export function OpenAreaSheet({
  opening,
  member: chosen,
  former = [],
  onClose,
  onAnswer,
}: {
  opening: Opening;
  /** Null: to be chosen from the members of today and those who have left. */
  member: Member | null;
  former?: Member[];
  onClose: () => void;
  /** Once there is nothing more to do here. */
  onAnswer: (answer: InspectionAnswer) => void;
}) {
  const router = useRouter();
  const { workspaceId, today, asksSecondPerson } = opening;
  const [memberId, setMemberId] = useState(chosen?.id ?? "");
  const member =
    chosen ??
    former.find(({ id }) => id === memberId) ??
    (memberId ? { id: memberId, name: pickedName(memberId) } : null);
  const [isOpenEnded, setOpenEnded] = useState(false);
  const [error, setError] = useState<string>();
  /** Null while they are loading. */
  const [approvers, setApprovers] = useState<Person[] | null>(null);
  useEffect(() => {
    if (!asksSecondPerson || !memberId) return;
    let isLeft = false;
    approversAction(workspaceId, memberId).then(
      (found) => isLeft || setApprovers(found),
      () => isLeft || setError("Das Laden ist fehlgeschlagen."),
    );
    return () => {
      isLeft = true;
    };
  }, [asksSecondPerson, workspaceId, memberId]);
  const nobody = asksSecondPerson && approvers?.length === 0;

  async function send(form: FormData) {
    if (asksSecondPerson && !approvers) {
      return setError("Es wird noch geladen, wer zustimmen kann.");
    }
    const text = (name: string) => String(form.get(name) ?? "");
    setError(undefined);
    const answer = await startInspectionAction(workspaceId, {
      memberId,
      reason: text("reason"),
      lastDay: isOpenEnded ? null : text("lastDay"),
      approverId: text("approverId") || null,
    }).catch(() => ({
      tone: "error" as const,
      message: "Das hat nicht geklappt. Versuche es noch einmal.",
    }));
    if ("href" in answer) router.push(answer.href);
    else if (answer.tone === "error") setError(answer.message);
    else {
      onAnswer(answer);
      onClose();
    }
  }

  return (
    <FormSheet
      title={
        chosen
          ? `Persönlichen Bereich von ${chosen.name} öffnen`
          : "Persönlichen Bereich öffnen"
      }
      submit={
        nobody ? null : asksSecondPerson ? "Zustimmung anfragen" : "Öffnen"
      }
      error={error}
      onSend={send}
      onClose={onClose}
    >
      <p>Du kannst lesen und Inhalte ins Team kopieren, aber nichts ändern.</p>
      {!chosen && (
        <Select
          label="Mitglied"
          name="memberId"
          required
          empty="Mitglied wählen"
          people={{
            scope: { kind: "inspection", workspaceId },
            besides: former.map(({ id, name }) => ({
              ...{ id, name },
              group: "Ausgeschieden",
            })),
          }}
          value={memberId}
          onChange={({ target }) => {
            setMemberId(target.value);
            setApprovers(null);
          }}
        />
      )}
      <TextArea
        label="Begründung"
        name="reason"
        required
        maxLength={INSPECTION_REASON_MAX_LENGTH}
        placeholder="Zum Beispiel: seit 14. Dezember krank, Übergabe für Halle 3 fehlt"
        data-autofocus={chosen ? "" : undefined}
      />
      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className="mb-1">Dauer</legend>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="min-h-target flex items-center gap-3">
            <input
              type="radio"
              name="duration"
              className={RADIO}
              checked={!isOpenEnded}
              onChange={() => setOpenEnded(false)}
            />
            Bis zum
          </label>
          {/* Not with the focus alone, which the Tab key only passes on. */}
          <div className="w-44 min-w-0" onClick={() => setOpenEnded(false)}>
            <DateField
              label="Enddatum"
              hideLabel
              name="lastDay"
              required={!isOpenEnded}
              min={today}
              defaultValue={addDays(today, DAYS)}
              onChange={() => setOpenEnded(false)}
            />
          </div>
        </div>
        <label className="min-h-target flex items-center gap-3">
          <input
            type="radio"
            name="duration"
            className={RADIO}
            checked={isOpenEnded}
            onChange={() => setOpenEnded(true)}
          />
          Bis auf Widerruf
        </label>
      </fieldset>
      {nobody ? (
        <p role="status">
          Eine zweite Person muss zustimmen, und es gibt keine weitere mit dem
          Recht dazu.
        </p>
      ) : (
        asksSecondPerson &&
        approvers && (
          <Select
            label="Zustimmung von"
            name="approverId"
            required
            options={approvers}
          />
        )
      )}
      {member && <p className="text-muted">{toldText(member, opening)}</p>}
    </FormSheet>
  );
}

/** For whoever has the right without the list of members. */
export function OpenAreaButton({
  opening,
  former,
}: {
  opening: Opening;
  former: Member[];
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button
        look="primary"
        icon="lockOpen"
        compact
        onClick={() => setOpen(true)}
      >
        Bereich öffnen
      </Button>
      {isOpen && (
        <OpenAreaSheet
          opening={opening}
          member={null}
          former={former}
          onClose={() => setOpen(false)}
          // The bar of the request appears with it.
          onAnswer={() => {}}
        />
      )}
    </span>
  );
}
