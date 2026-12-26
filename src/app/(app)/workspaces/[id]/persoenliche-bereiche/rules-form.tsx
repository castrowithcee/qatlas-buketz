"use client";

import { useActionState, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Segmented, Select, SwitchMark } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import {
  changeDepartureDaysAction,
  changeInspectionRuleAction,
  type InspectionAnswer,
} from "@/app/_ui/inspection/actions";
import type { InspectionSettings } from "@/lib/inspection";
import {
  INSPECTION_NOTICE_MAX_LENGTH,
  INSPECTION_RULES,
  LOOSENED_AFTER_DAYS,
  loosens,
  type InspectionRule,
} from "@/lib/inspection/rules";
import { RULE_LABELS, RULE_VALUES } from "@/lib/inspection/text";
import {
  DEPARTURE_DAYS,
  type DepartureDays,
} from "@/lib/personal/departure-rules";

const DEPARTURE_LABEL = "Nach dem Ausscheiden";

/** From strict to loose, but the shortest time first. */
const optionsOf = (rule: InspectionRule) =>
  (rule === "keep_months"
    ? INSPECTION_RULES[rule].toReversed()
    : [...INSPECTION_RULES[rule]]
  ).map((id) => ({ id: id as string, name: RULE_VALUES[rule][id]! }));

function hintOf(rule: InspectionRule, value: string): string {
  switch (rule) {
    case "access":
      return value === "off"
        ? "Niemand außer eingeladenen Personen kann einen persönlichen Bereich öffnen."
        : "Wer das Recht hat, kann einen Bereich öffnen und muss begründen, warum.";
    case "second_person":
      return "Der Bereich öffnet sich erst, wenn eine weitere Person mit dem Recht zugestimmt hat.";
    case "notify":
      return value === "now"
        ? "In der App und per E-Mail, mit Begründung, Dauer und Namen der Person, die geöffnet hat."
        : "In der App und per E-Mail, mit Begründung, Dauer und Namen der Person, die geöffnet hat. Spätestens 30 Tage nach dem Öffnen.";
    case "keep_months":
      return "Ältere Einträge werden gelöscht.";
  }
}

/** Each rule is saved at once. One that gets looser asks before, because it waits and all members hear of it. */
export function RuleRows({
  workspaceId,
  settings: { rules, waiting },
  timeZone,
  hasOpen,
  departureDays,
  children,
}: {
  workspaceId: string;
  settings: InspectionSettings;
  timeZone: string;
  /** Whether somebody looks into an area just now. */
  hasOpen: boolean;
  departureDays: DepartureDays | null;
  /** Stands between the rules of the access and the times. */
  children?: ReactNode;
}) {
  const [asked, setAsked] = useState<{
    rule: InspectionRule;
    value: string;
  } | null>(null);
  const [answer, setAnswer] = useState<InspectionAnswer | null>(null);
  const [isBusy, setBusy] = useState(false);

  async function send(change: () => Promise<InspectionAnswer>) {
    if (isBusy) return;
    setBusy(true);
    setAnswer(null);
    setAnswer(
      await change().catch(() => ({
        tone: "error" as const,
        message: "Das hat nicht geklappt. Versuche es noch einmal.",
      })),
    );
    setBusy(false);
  }
  const save = (rule: InspectionRule, value: string) =>
    send(() => changeInspectionRuleAction(workspaceId, { [rule]: value }));
  const isLooser = asked && loosens(asked.rule, rules[asked.rule], asked.value);
  function choose(rule: InspectionRule, value: string) {
    const isWaiting = waiting.some(
      (one) => one.rule === rule && one.value === value,
    );
    if (value === rules[rule] || isWaiting) return;
    if (
      loosens(rule, rules[rule], value) ||
      (rule === "access" && value === "off" && hasOpen)
    ) {
      setAsked({ rule, value });
    } else void save(rule, value);
  }

  const day = (at: string) =>
    new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone }).format(
      new Date(at),
    );
  function row(rule: InspectionRule, control: ReactNode) {
    const next = waiting.find((one) => one.rule === rule);
    return (
      <div className="flex flex-col gap-2 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex min-w-0 flex-[1_1_14rem] flex-col">
            <b className="font-semibold">{RULE_LABELS[rule]}</b>
            <span className="text-muted text-[0.8125rem]">
              {hintOf(rule, rules[rule])}
            </span>
          </span>
          <span className="min-w-0">{control}</span>
        </div>
        {next && (
          <div className="bg-notice-soft rounded-box flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
            <span className="min-w-0 flex-[1_1_12rem]">
              {`Vorgemerkt: Ab ${day(next.appliesAt)} gilt „${RULE_VALUES[rule][next.value]}“.`}
            </span>
            <Button
              aria-label={`${RULE_LABELS[rule]}: Vorgemerktes zurücknehmen`}
              onClick={() => void save(rule, rules[rule])}
            >
              Zurücknehmen
            </Button>
          </div>
        )}
      </div>
    );
  }
  const segments = (rule: InspectionRule) => (
    <Segmented
      compact
      label={RULE_LABELS[rule]}
      name={rule}
      options={optionsOf(rule).map(({ id, name }) => ({
        id,
        label: <span className="whitespace-nowrap">{name}</span>,
      }))}
      value={rules[rule]}
      onChange={(value) => choose(rule, value)}
    />
  );
  const asksTwo = rules.second_person === "on";

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="divide-rule border-rule divide-y border-y">
        {row("access", segments("access"))}
        {/* What counts once somebody may get in, also while that still waits. */}
        {(rules.access === "reason" ||
          waiting.some(({ rule }) => rule === "access")) && (
          <>
            {row(
              "second_person",
              <button
                type="button"
                role="switch"
                aria-checked={asksTwo}
                aria-label={RULE_LABELS.second_person}
                onClick={() => choose("second_person", asksTwo ? "off" : "on")}
                className="flex size-[44px] items-center justify-center"
              >
                <SwitchMark on={asksTwo} />
              </button>,
            )}
            {row("notify", segments("notify"))}
          </>
        )}
      </div>
      {children}
      <h2 className="text-base font-semibold">Fristen</h2>
      <div className="divide-rule border-rule divide-y border-y">
        {departureDays !== null && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <span className="flex min-w-0 flex-[1_1_14rem] flex-col">
              <b className="font-semibold">{DEPARTURE_LABEL}</b>
              <span className="text-muted text-[0.8125rem]">
                So lange bleibt der Bereich erhalten, danach wird er gelöscht.
                Eine kürzere Frist gilt nicht für schon Ausgeschiedene.
              </span>
            </span>
            <span className="min-w-0">
              <Select
                label={DEPARTURE_LABEL}
                hideLabel
                options={DEPARTURE_DAYS.map((days) => ({
                  id: String(days),
                  name: `${days} Tage`,
                }))}
                value={String(departureDays)}
                onChange={({ target }) =>
                  void send(() =>
                    changeDepartureDaysAction(
                      workspaceId,
                      Number(target.value) as DepartureDays,
                    ),
                  )
                }
              />
            </span>
          </div>
        )}
        {row(
          "keep_months",
          <Select
            label={RULE_LABELS.keep_months}
            hideLabel
            options={optionsOf("keep_months")}
            value={rules.keep_months}
            onChange={({ target }) => choose("keep_months", target.value)}
          />,
        )}
      </div>
      {answer && <Notice tone={answer.tone}>{answer.message}</Notice>}
      {asked && (
        <ConfirmSheet
          title={isLooser ? "Regel lockern" : "Zugriff ausschalten"}
          confirm={isLooser ? "Vormerken" : "Ausschalten"}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            void save(asked.rule, asked.value);
          }}
        >
          {isLooser
            ? `„${RULE_LABELS[asked.rule]}“ steht dann auf „${RULE_VALUES[asked.rule][asked.value]}“. Das gilt erst in ${LOOSENED_AFTER_DAYS} Tagen, und alle Mitglieder erfahren es sofort. Bis dahin kannst du es zurücknehmen.`
            : "Alle laufenden Zugriffe enden sofort."}
        </ConfirmSheet>
      )}
    </div>
  );
}

export function NoticeForm({
  workspaceId,
  notice,
}: {
  workspaceId: string;
  notice: string;
}) {
  const [entered, setEntered] = useState(notice);
  const [answer, submit, isBusy] = useActionState(
    async (): Promise<InspectionAnswer> =>
      changeInspectionRuleAction(workspaceId, { notice: entered }).catch(
        () => ({
          tone: "error",
          message: "Das hat nicht geklappt. Versuche es noch einmal.",
        }),
      ),
    null,
  );
  return (
    <form action={submit} className="flex flex-col items-start gap-3">
      <div className="w-full">
        <TextArea
          label="Eigener Hinweis (freiwillig)"
          name="notice"
          maxLength={INSPECTION_NOTICE_MAX_LENGTH}
          value={entered}
          onChange={({ target }) => setEntered(target.value)}
        />
      </div>
      {answer && <Notice tone={answer.tone}>{answer.message}</Notice>}
      <SubmitButton busy={isBusy}>Speichern</SubmitButton>
    </form>
  );
}
