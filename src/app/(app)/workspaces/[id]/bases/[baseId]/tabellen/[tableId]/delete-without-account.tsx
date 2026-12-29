import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { DateField } from "@/app/_ui/date-field";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { placeTrashPath } from "@/lib/auth/routes";
import type { WithoutAccountQuery } from "@/lib/bases";
import type { TablePlace } from "./types";
import {
  countWithoutAccountAction,
  deleteWithoutAccountAction,
} from "./without-account-actions";

const HOUR = 3_600_000;
const SPANS = [
  { id: "all", name: "Gesamter Zeitraum" },
  { id: "hour", name: "Letzte Stunde", ms: HOUR },
  { id: "day", name: "Letzte 24 Stunden", ms: 24 * HOUR },
  { id: "week", name: "Letzte 7 Tage", ms: 7 * 24 * HOUR },
  { id: "from", name: "Ab einem Zeitpunkt" },
] as const;
type Span = (typeof SPANS)[number]["id"];

/** From when on, undefined for all and null as long as it is not entered. */
function sinceOf(span: Span, from: string): string | undefined | null {
  const chosen = SPANS.find(({ id }) => id === span)!;
  if ("ms" in chosen) return new Date(Date.now() - chosen.ms).toISOString();
  if (span === "all") return undefined;
  const entered = new Date(from);
  return Number.isNaN(entered.getTime()) ? null : entered.toISOString();
}

const counted = (count: number) =>
  count === 1 ? "1 Eintrag" : `${count.toLocaleString("de-DE")} Einträge`;
const toTrash = (count: number) =>
  `${counted(count)} ${count === 1 ? "kommt" : "kommen"} in den Papierkorb. Filter der Ansicht zählen dabei nicht.`;
const inTrash = (count: number) =>
  `${counted(count)} ${count === 1 ? "liegt" : "liegen"} jetzt im Papierkorb.`;
const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";
const STUCK =
  "Der Rest wird gerade von anderen geändert und ist noch da. Versuche es gleich erneut.";

/** What was counted, and with that what is deleted: what comes in later stays. */
type Counted = {
  query: WithoutAccountQuery & { until: string };
  count: number;
};
type Outcome = { deleted: number; problem?: string; isStopped?: boolean };

/** Puts the entries that somebody added without an account into the trash, those of one app or since some time. */
export function DeleteWithoutAccount({
  place,
  onClose,
  onDeleted,
}: {
  place: TablePlace;
  onClose: () => void;
  /** Some of them are gone. */
  onDeleted: () => void;
}) {
  const [appId, setAppId] = useState("");
  const [span, setSpan] = useState<Span>("all");
  const [from, setFrom] = useState("");
  /** Of all of them, so that the choice stays the same. */
  const [apps, setApps] = useState<{ id: string; name: string }[]>([]);
  const [found, setFound] = useState<Counted | null>(null);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const isStopped = useRef(false);
  const { workspaceId, baseId, tableId } = place;

  useEffect(() => {
    let isStale = false;
    const since = sinceOf(span, from);
    if (since === null) return;
    const query = { ...(appId && { appId }), ...(since && { since }) };
    countWithoutAccountAction({ workspaceId, baseId, tableId }, query)
      .catch(() => null)
      .then((answer) => {
        if (isStale) return;
        if (answer?.status !== "ok") {
          return setProblem(answer?.message ?? NO_ANSWER);
        }
        const { count, until, apps } = answer;
        setFound({ query: { ...query, until }, count });
        if (!appId && !since) {
          setApps(apps.flatMap(({ app }) => app ?? []));
        }
      });
    return () => {
      isStale = true;
    };
  }, [workspaceId, baseId, tableId, appId, span, from]);

  /** Another choice is counted anew. */
  function choose(change: () => void) {
    setFound(null);
    setProblem(undefined);
    change();
  }

  async function run({ query }: Counted) {
    isStopped.current = false;
    let deleted = 0;
    const end = (more: Omit<Outcome, "deleted"> = {}) => {
      setDone(null);
      setOutcome({ deleted, ...more });
      if (deleted > 0) onDeleted();
    };
    for (;;) {
      setDone(deleted);
      const part = await deleteWithoutAccountAction(
        { workspaceId, baseId, tableId },
        query,
      ).catch(() => null);
      if (part?.status !== "deleted") {
        return end({ problem: part?.message ?? NO_ANSWER });
      }
      deleted += part.count;
      if (!part.more) return end();
      if (part.count === 0) return end({ problem: STUCK });
      if (isStopped.current) return end({ isStopped: true });
    }
  }
  const stop = () => {
    isStopped.current = true;
  };
  const isRunning = done !== null;
  function close() {
    // The part that is on its way still comes to its end.
    stop();
    onClose();
  }

  const isWaiting = !found && !problem && (span !== "from" || from !== "");
  return (
    <Sheet
      title="Ohne Konto erfasste Einträge löschen"
      onClose={close}
      footer={
        outcome ? (
          <Button key="done" look="primary" autoFocus onClick={close}>
            Fertig
          </Button>
        ) : isRunning ? (
          <Button key="stop" autoFocus onClick={stop}>
            Anhalten
          </Button>
        ) : (
          <>
            <Button onClick={close}>Abbrechen</Button>
            <Button
              look="danger"
              disabled={!found?.count}
              onClick={() => void run(found!)}
            >
              {found?.count ? `${counted(found.count)} löschen` : "Löschen"}
            </Button>
          </>
        )
      }
    >
      {outcome ? (
        <div className="flex flex-col items-start gap-3 text-sm">
          {outcome.problem && <Notice tone="error">{outcome.problem}</Notice>}
          <p role="status">
            {outcome.deleted > 0
              ? inTrash(outcome.deleted)
              : "Es wurde nichts gelöscht."}
            {outcome.isStopped && " Der Rest ist noch da."}
          </p>
          {outcome.deleted > 0 && (
            <Link href={placeTrashPath(baseId)} className={buttonClass()}>
              Zum Papierkorb
            </Link>
          )}
        </div>
      ) : isRunning ? (
        <label className="flex flex-col gap-2 text-sm">
          <span role="status">
            {`${done.toLocaleString("de-DE")} von ${counted(found!.count)} gelöscht`}
          </span>
          <progress
            className="accent-accent h-3 w-full"
            value={done}
            max={found!.count}
          />
        </label>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          {apps.length > 0 && (
            <Select
              label="App"
              value={appId}
              empty="Alle Apps"
              options={apps}
              onChange={({ target }) => choose(() => setAppId(target.value))}
            />
          )}
          <Select
            label="Zeitraum"
            value={span}
            options={[...SPANS]}
            onChange={({ target }) =>
              choose(() => setSpan(target.value as Span))
            }
          />
          {span === "from" && (
            <DateField
              label="Erfasst ab"
              withTime
              isPast
              value={from}
              onChange={({ target }) => choose(() => setFrom(target.value))}
            />
          )}
          {problem && <Notice tone="error">{problem}</Notice>}
          <div className="grid *:col-start-1 *:row-start-1">
            <p role="status">
              {isWaiting && "Einträge werden gezählt …"}
              {found &&
                (found.count === 0
                  ? "Dafür gibt es keine Einträge."
                  : toTrash(found.count))}
            </p>
            {/* Keeps the room of the longest text, so that no control moves under a finger. */}
            <p aria-hidden="true" className="invisible">
              {toTrash(1_000_000)}
            </p>
          </div>
        </div>
      )}
    </Sheet>
  );
}
