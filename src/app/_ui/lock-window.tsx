"use client";

import Link from "next/link";
import {
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { AccessLabel } from "./access-label";
import { Avatar } from "./actor";
import { Button } from "./button";
import { SwitchMark } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { Notice } from "./form";
import { Icon } from "./icons";
import {
  hiddenText,
  lockPersonName,
  type Lock,
  type LockChange,
  type LockPeople,
  type LockPerson,
} from "./lock-people";
import { Menu } from "./menu";
import { flatList } from "./property";
import { Sheet } from "./sheet";

export type LockWindowProps = {
  /** What it is about in a sentence, such as "diese Seite", and what it is called. */
  what: string;
  name: string;
  lock: Lock | null;
  /** Null as long as it is not restricted. */
  people: LockPeople | null;
  /** The account that looks at it. */
  me: string;
  /** Whether a list keeps nobody or not this account from changing it. */
  isIn: boolean;
  /** Whether it has the right to edit there, whatever the list says. */
  mayEdit: boolean;
  /** Whether it manages the place, and so the list. */
  mayRestrict: boolean;
  /** With it the list can be for what lies below as well. */
  coversLabel?: string;
  /** Says what came of it. */
  change: (to: LockChange) => Promise<{ ok: boolean; message: string }>;
  /** Whom one may enter. */
  load: () => Promise<{ candidates: LockPerson[] } | { message: string }>;
};

const STAGES = [
  {
    lock: null,
    label: "Alle mit Bearbeitungsrecht",
    detail: "Offen, jede Änderung gilt sofort",
  },
  {
    lock: "locked",
    label: "Erst nach dem Entsperren",
    detail: "Schützt vor Versehen. Jeder mit Bearbeitungsrecht kann entsperren",
  },
  {
    lock: "restricted",
    label: "Nur bestimmte Personen",
    detail: "Alle anderen lesen weiter",
  },
] as const;

type LockState = {
  lock: Lock | null;
  isLockedToo: boolean;
  entered: LockPerson[];
  hidden: number;
  covers: boolean;
};

/**
 * What holds as far as this account knows, with its last change ahead of the answer. Outlives the window: opened
 * again while that is still under way, it would show and decide by the list as it was before.
 */
export function useLockChange({ lock, people, change }: LockWindowProps) {
  const [isBusy, startTransition] = useTransition();
  // A list of its own is what one decides on here, also where a lock comes before it.
  const hasList = people !== null && !people.from;
  const [shown, showNow] = useOptimistic<LockState>({
    lock: hasList ? "restricted" : lock,
    isLockedToo: hasList && lock === "locked",
    entered: people?.entered ?? [],
    hidden: people?.hidden ?? 0,
    covers: people?.covers ?? false,
  });
  const [answer, setAnswer] = useState<{ ok: boolean; message: string }>();
  function send(to: LockChange, next: LockState) {
    startTransition(async () => {
      showNow(next);
      setAnswer(undefined);
      const answer = await change(to).catch(() => ({
        ok: false,
        message: NO_ANSWER,
      }));
      startTransition(() => setAnswer(answer));
    });
  }
  return { isBusy, shown, answer, setAnswer, send };
}

type Asked = { title: string; text: string; confirm: string; run: () => void };

/** Who may change something, in three stages. What that is, is known only to whoever opens it. */
export function LockWindow({
  what,
  name,
  people,
  me,
  isIn,
  mayEdit,
  mayRestrict,
  coversLabel,
  load,
  state,
  onClose,
}: LockWindowProps & {
  state: ReturnType<typeof useLockChange>;
  onClose: () => void;
}) {
  const from = people?.from ?? null;
  const ownsList = mayRestrict && !from;
  const { isBusy, shown, answer, setAnswer, send } = state;
  const { entered, hidden, covers } = shown;
  const [candidates, setCandidates] = useState<LockPerson[]>();
  const [asked, setAsked] = useState<Asked | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const loading = useRef(load);
  useEffect(() => {
    if (!ownsList) return;
    let isStale = false;
    void loading
      .current()
      .catch(() => ({ message: NO_ANSWER }))
      .then((found) => {
        if (isStale) return;
        if ("candidates" in found) setCandidates(found.candidates);
        else setAnswer({ ok: false, message: found.message });
      });
    return () => {
      isStale = true;
    };
  }, [ownsList, setAnswer]);

  // A row that is gone took its button along, and with that the focus.
  const count = entered.length;
  useEffect(() => {
    if (document.activeElement === document.body) list.current?.focus();
  }, [count]);

  function restrict(next: Partial<typeof shown>) {
    const all = {
      ...shown,
      ...next,
      lock: "restricted" as const,
      isLockedToo: false,
    };
    const ids = (kind: LockPerson["kind"]) =>
      all.entered.filter((it) => it.kind === kind).map(({ id }) => id);
    send(
      {
        lock: "restricted",
        accounts: ids("account"),
        groups: ids("group"),
        covers: all.covers,
      },
      all,
    );
  }

  const isMe = ({ kind, id }: LockPerson) => kind === "account" && id === me;
  const NOBODY = `Dann kann niemand mehr ${what} bearbeiten, auch du nicht. Alle können weiter lesen, und du kannst jederzeit wieder jemanden eintragen.`;

  function choose(next: Lock | null) {
    if (next === "restricted") {
      const own = candidates?.find(isMe);
      const start = {
        entered: mayEdit
          ? [own ?? { kind: "account" as const, id: me, name: "Du" }]
          : [],
        hidden: 0,
        covers: false,
      };
      if (mayEdit) return restrict(start);
      return setAsked({
        title: "Noch niemand eingetragen",
        text: NOBODY,
        confirm: "Trotzdem einschränken",
        run: () => restrict(start),
      });
    }
    const run = () =>
      send(
        { lock: next },
        {
          lock: next,
          isLockedToo: false,
          entered: [],
          hidden: 0,
          covers: false,
        },
      );
    // Only what can be made again with one click goes without a question.
    if (hidden === 0 && entered.every(isMe)) return run();
    setAsked({
      title: "Liste aufheben",
      text: `Alle mit Bearbeitungsrecht können ${what} dann ${next ? "nach dem Entsperren " : ""}wieder ändern. Die Liste der eingetragenen Personen geht dabei verloren.`,
      confirm: "Liste aufheben",
      run,
    });
  }

  function remove(person: LockPerson) {
    const rest = entered.filter((it) => it !== person);
    const run = () => restrict({ entered: rest });
    const ask = (title: string, text: string) =>
      setAsked({ title, text, confirm: "Entfernen", run });
    const readsOnly = `kannst du ${what} danach nur noch lesen`;
    const back =
      "Die Liste kannst du weiter ändern und dich selbst wieder eintragen.";
    if (rest.length === 0 && hidden === 0) {
      return ask("Niemanden mehr eintragen", NOBODY);
    }
    if (isMe(person)) {
      const isMaybeIn = hidden > 0 || rest.some(({ kind }) => kind === "group");
      return ask(
        "Dich selbst entfernen",
        `${isMaybeIn ? `Gehörst du zu keiner eingetragenen Gruppe, ${readsOnly}` : `Damit ${readsOnly}`}. ${back}`,
      );
    }
    if (person.kind === "group" && isIn && !entered.some(isMe)) {
      return ask(
        "Gruppe entfernen",
        `Gehörst du nur über diese Gruppe dazu, ${readsOnly}. ${back}`,
      );
    }
    run();
  }

  const left = candidates?.filter(
    ({ kind, id }) => !entered.some((it) => it.kind === kind && it.id === id),
  );
  const keyOf = ({ kind, id }: LockPerson) => `${kind}:${id}`;
  function may(next: Lock | null): boolean {
    if (from) return false;
    if (next === "restricted") return mayRestrict;
    if (shown.lock === "restricted") {
      return mayRestrict && (next === null || mayEdit);
    }
    return mayEdit;
  }

  return (
    <>
      <Sheet title={`Wer darf „${name}“ bearbeiten?`} onClose={onClose}>
        <fieldset
          aria-busy={isBusy}
          className="flex min-w-0 flex-col gap-1 text-sm"
        >
          <legend className="sr-only">Bearbeiten</legend>
          {STAGES.map(({ lock: stage, label, detail }) => {
            const isChosen = shown.lock === stage;
            return (
              <label
                key={label}
                className="min-h-target rounded-control has-enabled:hover:bg-hover has-disabled:text-muted has-focus-visible:outline-accent flex items-start gap-2.5 px-1 py-2 has-focus-visible:outline-2"
              >
                <input
                  type="radio"
                  name="lock"
                  checked={isChosen}
                  disabled={!may(stage)}
                  data-autofocus={(isChosen && may(stage)) || undefined}
                  onChange={() => choose(stage)}
                  className="accent-accent mt-px size-[1.125rem] min-h-0 min-w-0 shrink-0 outline-none"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="font-[550]">{label}</span>
                  <span className="text-muted text-[0.8125rem] leading-[1.125rem]">
                    {detail}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {answer && !answer.ok && <Notice tone="error">{answer.message}</Notice>}
        <p role="status" className="sr-only">
          {answer?.ok ? answer.message : ""}
        </p>
        {(shown.lock === "restricted" || from) && (
          <div
            ref={list}
            tabIndex={-1}
            className="flex min-w-0 flex-col items-start gap-3 text-sm outline-none"
          >
            {from && (
              <p className="wrap-anywhere">
                Festgelegt an {from.where}{" "}
                <Link href={from.href} className="underline">
                  „{from.name}“
                </Link>
                . Nur dort lässt sich das ändern.
                {shown.lock === "locked" &&
                  " Zusätzlich ist hier gegen versehentliche Änderungen gesperrt."}
              </p>
            )}
            {shown.isLockedToo && (
              <p>
                Zusätzlich ist hier gegen versehentliche Änderungen gesperrt.
                {ownsList && " Das endet, sobald du hier etwas änderst."}
              </p>
            )}
            {entered.length + hidden === 0 ? (
              <p className="text-muted">
                Noch niemand eingetragen. Bis dahin kann niemand {what}{" "}
                bearbeiten.
              </p>
            ) : (
              <ul
                aria-label="Dürfen bearbeiten"
                className={`${flatList} w-full`}
              >
                {entered.map((person) => (
                  <li
                    key={keyOf(person)}
                    className="flex min-h-12 items-center gap-3 py-1"
                  >
                    <AccessLabel
                      kind={person.kind === "group" ? "group" : "user"}
                      id={person.id}
                      name={lockPersonName(person)}
                      details={[]}
                    />
                    {ownsList && (
                      <Button
                        look="quiet"
                        icon="close"
                        label={`${lockPersonName(person)} entfernen`}
                        onClick={() => remove(person)}
                      />
                    )}
                  </li>
                ))}
                {hidden > 0 && (
                  <li className="text-muted py-3">
                    {hiddenText(hidden)}, die du hier nicht siehst
                  </li>
                )}
              </ul>
            )}
            {ownsList && left && left.length > 0 && (
              <Menu
                label="Person oder Gruppe hinzufügen"
                look="secondary"
                searchable
                items={left.map((person) => ({
                  id: keyOf(person),
                  label: lockPersonName(person),
                  checked: false,
                  toggle: true,
                  sign:
                    person.kind === "group" ? (
                      <Icon
                        name="users"
                        className="text-muted mx-[0.1875rem]"
                      />
                    ) : (
                      <Avatar name={person.name} id={person.id} />
                    ),
                }))}
                onSelect={(key) =>
                  restrict({
                    entered: [
                      ...entered,
                      left.find((person) => keyOf(person) === key)!,
                    ],
                  })
                }
              >
                <Icon name="plus" />
                Person oder Gruppe hinzufügen
              </Menu>
            )}
            {ownsList && left?.length === 0 && (
              <p className="text-muted">
                Alle, die hier bearbeiten dürfen, sind schon eingetragen.
              </p>
            )}
            {coversLabel && (
              <button
                type="button"
                role="switch"
                aria-checked={covers}
                disabled={!ownsList}
                onClick={() => restrict({ covers: !covers })}
                className="rounded-control disabled:text-muted flex min-h-11 w-full flex-wrap items-center justify-between gap-3 text-left"
              >
                {coversLabel}
                <SwitchMark on={covers} />
              </button>
            )}
          </div>
        )}
        <p className="text-muted text-sm">
          Bestimmte Personen festlegen dürfen nur Verwalter dieses Ortes
          {mayRestrict
            ? ", auch wenn sie selbst nicht in der Liste stehen."
            : mayEdit
              ? ". Du bist hier Bearbeiter."
              : "."}
        </p>
      </Sheet>
      {asked && (
        <ConfirmSheet
          title={asked.title}
          confirm={asked.confirm}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            asked.run();
          }}
        >
          {asked.text}
        </ConfirmSheet>
      )}
    </>
  );
}
