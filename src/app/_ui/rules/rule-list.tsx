"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../button";
import { SwitchMark } from "../choice";
import { Notice } from "../form";
import { Icon, type IconName } from "../icons";
import { Menu } from "../menu";
import { flatList } from "../property";
import { SetUpBy } from "../set-up-by";
import { Sheet } from "../sheet";
import { RunLog } from "./run-log";
import type { RuleEntry, RunPage } from "./types";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";
const TAKEN = "Regel handelt jetzt mit deinen Rechten";

const sentence = ({ when, then }: RuleEntry) => `Wenn ${when}, dann ${then}`;

export type RuleGroup<R> = {
  id: string;
  /** Missing: the only group, without a heading. */
  heading?: string;
  rules: R[];
};

type Open<R> =
  { kind: "create" } | { kind: "edit" | "log" | "remove"; rule: R };

export type RuleWindow<R, D> = {
  data: D;
  /** Missing for a new rule. */
  rule?: R;
  /** The rule as it is now. */
  current?: R;
  onClose: () => void;
  onSaved: () => void;
};

/** The rules of a place with their switches, their log and their removal. */
export function RuleList<R extends RuleEntry, D>({
  data,
  groups,
  intro,
  empty,
  forbidden,
  hiddenTarget,
  icon = () => "zap",
  selfId,
  startOpen = false,
  head,
  window: ruleWindow,
  setActive,
  remove,
  loadRuns,
}: {
  /** Null without the right to manage the place. */
  data: D | null;
  groups: (data: D) => RuleGroup<R>[];
  intro: string;
  empty: ReactNode;
  forbidden: string;
  /** In the log, in place of what set off a run and is not seen. */
  hiddenTarget: string;
  icon?: (rule: R) => IconName;
  selfId: string;
  /** With the window of a new rule. */
  startOpen?: boolean;
  /** The main action of the place, which opens the window of a new rule. */
  head: (create: () => void) => ReactNode;
  window: (props: RuleWindow<R, D>) => ReactNode;
  /** Null once switched, else why not. */
  setActive: (rule: R) => Promise<string | null>;
  remove: (rule: R) => Promise<string | null>;
  loadRuns: (ruleId: string, after: string | null) => Promise<RunPage | null>;
}) {
  // An open window stays with what it offered when the right goes away.
  const [kept, setKept] = useState(data);
  if (data && data !== kept) setKept(data);
  const [open, setOpen] = useState<Open<R> | null>(
    startOpen && data ? { kind: "create" } : null,
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const [removed, setRemoved] = useState(0);
  // Only once the window is gone: nothing behind an open one takes the focus.
  useEffect(() => {
    if (removed) notice.current?.focus();
  }, [removed]);

  const close = () => setOpen(null);
  const tell = (message: string) => {
    setError(null);
    setStatus(message);
  };
  const find = (from: D, id: string) =>
    groups(from)
      .flatMap(({ rules }) => rules)
      .find((rule) => rule.id === id);

  async function toggle(rule: R) {
    if (busy) return;
    setBusy(rule.id);
    const refusal = await setActive(rule).catch(() => FAILED);
    setBusy(null);
    if (refusal) {
      setStatus("");
      return setError(refusal);
    }
    tell(
      rule.active
        ? "Regel ausgeschaltet"
        : rule.account.id !== selfId
          ? TAKEN
          : "Regel eingeschaltet",
    );
  }

  const row = (rule: R) => (
    <li key={rule.id} className="flex items-center gap-2 py-2 sm:gap-3">
      <Icon name={icon(rule)} className="text-muted size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col text-sm wrap-anywhere">
        <p>
          <span className="text-muted">Wenn</span>{" "}
          <span className="font-semibold">{rule.when}</span>
        </p>
        <p className="text-muted">Dann {rule.then}</p>
        {rule.halted ? (
          <p className="text-negative">Angehalten: {rule.halted}</p>
        ) : (
          <p className="text-muted">
            {!rule.active && "Ausgeschaltet. "}
            {rule.last}, handelt für {rule.account.name}
          </p>
        )}
        {rule.tokenName !== null && <SetUpBy {...rule} />}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={rule.active}
        aria-label={`Regel aktiv: ${sentence(rule)}`}
        aria-busy={busy === rule.id}
        onClick={() => void toggle(rule)}
        className="flex size-[44px] shrink-0 items-center justify-center"
      >
        <SwitchMark on={rule.active} />
      </button>
      <Menu
        label={`Aktionen für Regel: ${sentence(rule)}`}
        look="quiet"
        items={[
          { id: "edit", label: "Bearbeiten", icon: "edit" },
          { id: "log", label: "Protokoll", icon: "history" },
          {
            id: "remove",
            label: "Löschen",
            icon: "trash",
            danger: true,
            separated: true,
          },
        ]}
        onSelect={(kind) => {
          tell("");
          setOpen({ kind: kind as "edit" | "log" | "remove", rule });
        }}
      />
    </li>
  );

  const shown = data && groups(data).filter(({ rules }) => rules.length > 0);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="sr-only">Regeln</h2>
      {data && head(() => setOpen({ kind: "create" }))}
      <p className="text-muted text-sm">{intro}</p>
      <p
        ref={notice}
        role="status"
        tabIndex={-1}
        className="text-sm empty:sr-only"
      >
        {status}
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {!shown ? (
        <Notice tone="error">{forbidden}</Notice>
      ) : shown.length === 0 ? (
        empty
      ) : (
        shown.map(({ id, heading, rules }) =>
          heading === undefined ? (
            <ul key={id} aria-label="Regeln" className={flatList}>
              {rules.map(row)}
            </ul>
          ) : (
            <div key={id} className="flex flex-col gap-1">
              <h3 className="flex gap-2 text-sm font-semibold wrap-anywhere">
                {heading}
                <span className="text-muted font-normal">{rules.length}</span>
              </h3>
              <ul aria-label={`Regeln: ${heading}`} className={flatList}>
                {rules.map(row)}
              </ul>
            </div>
          ),
        )
      )}
      {kept &&
        (open?.kind === "create" || open?.kind === "edit") &&
        ruleWindow({
          data: kept,
          rule: open.kind === "edit" ? open.rule : undefined,
          current: open.kind === "edit" ? find(kept, open.rule.id) : undefined,
          onClose: close,
          onSaved: () => {
            close();
            tell(
              open.kind === "create"
                ? "Regel angelegt"
                : !open.rule.active
                  ? "Regel gespeichert. Sie ist noch ausgeschaltet."
                  : open.rule.account.id !== selfId
                    ? TAKEN
                    : "Regel gespeichert",
            );
          },
        })}
      {open?.kind === "log" && (
        <RunLog
          title={sentence(open.rule)}
          load={(after) => loadRuns(open.rule.id, after)}
          hidden={hiddenTarget}
          onClose={close}
        />
      )}
      {open?.kind === "remove" && (
        <RemoveRule
          rule={(kept && find(kept, open.rule.id)) ?? open.rule}
          remove={remove}
          onClose={close}
          onRemoved={() => {
            close();
            tell("Regel gelöscht");
            setRemoved((count) => count + 1);
          }}
        />
      )}
    </section>
  );
}

function RemoveRule<R extends RuleEntry>({
  rule,
  remove,
  onClose,
  onRemoved,
}: {
  rule: R;
  remove: (rule: R) => Promise<string | null>;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    const answer = await remove(rule).catch(() => FAILED);
    setBusy(false);
    setRefusal(answer);
    if (answer === null) onRemoved();
  }

  return (
    <Sheet
      title="Regel löschen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button look="danger" onClick={send} disabled={busy}>
            Endgültig löschen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm">
        <p className="wrap-anywhere">
          Die Regel „{sentence(rule)}“ wird mit Protokoll und wartenden
          Ausführungen gelöscht. Das lässt sich nicht rückgängig machen.
        </p>
        {refusal && <Notice tone="error">{refusal}</Notice>}
      </div>
    </Sheet>
  );
}
