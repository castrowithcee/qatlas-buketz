"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { SwitchMark } from "@/app/_ui/choice";
import { EmptyState } from "@/app/_ui/empty-state";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { PlaceAction } from "@/app/_ui/place-action";
import { flatList } from "@/app/_ui/property";
import { Sheet } from "@/app/_ui/sheet";
import { removeRuleAction, setRuleActiveAction } from "./actions";
import type { RuleData, RuleItem } from "./rule-data";
import { RuleSheet } from "./rule-sheet";
import { RunLog } from "./run-log";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";
const TAKEN = "Regel handelt jetzt mit deinen Rechten";

const sentence = ({ when, then }: RuleItem) => `Wenn ${when}, dann ${then}`;

type Open =
  { kind: "create" } | { kind: "edit" | "log" | "remove"; rule: RuleItem };

export function RuleScreen({
  workspaceId,
  projectId,
  selfId,
  archived,
  data,
}: {
  workspaceId: string;
  projectId: string;
  selfId: string;
  archived: boolean;
  /** Null without the right to manage the project. */
  data: RuleData | null;
}) {
  // An open window stays with what it offered when the right goes away.
  const [kept, setKept] = useState(data);
  if (data && data !== kept) setKept(data);
  const [open, setOpen] = useState<Open | null>(null);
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

  async function toggle(rule: RuleItem) {
    if (busy) return;
    setBusy(rule.id);
    const refusal = await setRuleActiveAction(
      projectId,
      rule.id,
      rule.version,
      !rule.active,
    ).catch(() => FAILED);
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

  return (
    <section className="flex flex-col gap-3">
      <h2 className="sr-only">Regeln</h2>
      {data && !archived && (
        <PlaceAction>
          <Button
            look="primary"
            icon="plus"
            compact
            onClick={() => setOpen({ kind: "create" })}
          >
            Regel
          </Button>
        </PlaceAction>
      )}
      <p className="text-muted text-sm">
        Regeln anlegen und ändern dürfen nur Verwalter. Eine Regel handelt mit
        den Rechten der Person, die sie zuletzt geändert hat.
      </p>
      <p
        ref={notice}
        role="status"
        tabIndex={-1}
        className="text-sm empty:sr-only"
      >
        {status}
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {!data ? (
        <Notice tone="error">
          Du darfst die Regeln dieses Projekts nicht verwalten.
        </Notice>
      ) : data.rules.length === 0 ? (
        <EmptyState title="Noch keine Regeln">
          Lass Buketz Routine erledigen, zum Beispiel jemanden benachrichtigen,
          sobald eine Aufgabe in Prüfung geht.
        </EmptyState>
      ) : (
        <ul aria-label="Regeln" className={flatList}>
          {data.rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-2 py-2 sm:gap-3">
              <Icon name="zap" className="text-muted size-4 shrink-0" />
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
          ))}
        </ul>
      )}
      {kept && (open?.kind === "create" || open?.kind === "edit") && (
        <RuleSheet
          workspaceId={workspaceId}
          projectId={projectId}
          choices={kept.choices}
          rule={open.kind === "edit" ? open.rule : undefined}
          current={
            open.kind === "edit"
              ? kept.rules.find(({ id }) => id === open.rule.id)
              : undefined
          }
          onClose={close}
          onSaved={() => {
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
          }}
        />
      )}
      {open?.kind === "log" && (
        <RunLog
          workspaceId={workspaceId}
          projectId={projectId}
          ruleId={open.rule.id}
          title={sentence(open.rule)}
          onClose={close}
        />
      )}
      {open?.kind === "remove" && (
        <RemoveRule
          projectId={projectId}
          rule={kept?.rules.find(({ id }) => id === open.rule.id) ?? open.rule}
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

function RemoveRule({
  projectId,
  rule,
  onClose,
  onRemoved,
}: {
  projectId: string;
  rule: RuleItem;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    const answer = await removeRuleAction(
      projectId,
      rule.id,
      rule.version,
    ).catch(() => FAILED);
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
          <Button look="danger" onClick={remove} disabled={busy}>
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
