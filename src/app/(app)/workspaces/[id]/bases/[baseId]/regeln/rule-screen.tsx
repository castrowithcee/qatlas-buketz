"use client";

import { EmptyState } from "@/app/_ui/empty-state";
import { RuleList } from "@/app/_ui/rules/rule-list";
import { useOfferMainAction } from "../main-action";
import {
  loadRunsAction,
  removeRuleAction,
  setRuleActiveAction,
} from "./actions";
import type { RuleData } from "./rule-data";
import { RuleSheet } from "./rule-sheet";

/** Puts the button of a new rule into the head of the base. */
function OfferRule({ create }: { create: () => void }) {
  useOfferMainAction("Regel", create);
  return null;
}

export function RuleScreen({
  workspaceId,
  baseId,
  selfId,
  takesChanges,
  button,
  data,
}: {
  workspaceId: string;
  baseId: string;
  selfId: string;
  takesChanges: boolean;
  /** The button a new rule was asked for, its window is open from the start. */
  button?: { tableId: string; fieldId: string };
  /** Null without the right to manage the base. */
  data: RuleData | null;
}) {
  return (
    <RuleList
      data={data}
      groups={({ rules, choices }) =>
        choices.tables.map(({ id, name }) => ({
          id,
          heading: name,
          rules: rules.filter((rule) => rule.trigger.tableId === id),
        }))
      }
      workflows={({ workflows }) => workflows}
      intro="Regeln anlegen und ändern dürfen nur Verwalter. Eine Regel handelt mit den Rechten der Person, die sie zuletzt geändert hat."
      empty={
        <EmptyState title="Noch keine Regeln">
          Lass Qatlas One Routine erledigen, zum Beispiel eine Aufgabe anlegen,
          sobald ein Bestand zu niedrig ist.
        </EmptyState>
      }
      forbidden="Du darfst die Regeln dieser Base nicht verwalten."
      hiddenTarget="Eintrag nicht sichtbar"
      icon={(rule) =>
        rule.trigger.type === "entry.button_pressed" ? "button" : "zap"
      }
      selfId={selfId}
      startOpen={
        takesChanges && !!button && !data?.choices.taken[button.fieldId]
      }
      head={(create) => takesChanges && <OfferRule create={create} />}
      window={({ data, ...props }) => (
        <RuleSheet
          workspaceId={workspaceId}
          baseId={baseId}
          choices={data.choices}
          button={button}
          {...props}
        />
      )}
      setActive={(rule) =>
        setRuleActiveAction(baseId, rule.id, rule.version, !rule.active)
      }
      remove={(rule) => removeRuleAction(baseId, rule.id, rule.version)}
      loadRuns={(ruleId, after) =>
        loadRunsAction(workspaceId, baseId, ruleId, after)
      }
    />
  );
}
