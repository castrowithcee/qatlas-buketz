"use client";

import { Button } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { PlaceAction } from "@/app/_ui/place-action";
import { RuleList } from "@/app/_ui/rules/rule-list";
import {
  loadRunsAction,
  removeRuleAction,
  setRuleActiveAction,
} from "./actions";
import type { RuleData } from "./rule-data";
import { RuleSheet } from "./rule-sheet";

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
  return (
    <RuleList
      data={data}
      groups={({ rules }) => [{ id: "rules", rules }]}
      workflows={({ workflows }) => workflows}
      intro="Regeln anlegen und ändern dürfen nur Verwalter. Eine Regel handelt mit den Rechten der Person, die sie zuletzt geändert hat."
      empty={
        <EmptyState title="Noch keine Regeln">
          Lass Qatlas One Routine erledigen, zum Beispiel jemanden
          benachrichtigen, sobald eine Aufgabe in Prüfung geht.
        </EmptyState>
      }
      forbidden="Du darfst die Regeln dieses Projekts nicht verwalten."
      hiddenTarget="Aufgabe nicht sichtbar"
      selfId={selfId}
      head={(create) =>
        !archived && (
          <PlaceAction>
            <Button look="primary" icon="plus" compact onClick={create}>
              Regel
            </Button>
          </PlaceAction>
        )
      }
      window={({ data, ...props }) => (
        <RuleSheet
          workspaceId={workspaceId}
          projectId={projectId}
          choices={data.choices}
          {...props}
        />
      )}
      setActive={(rule) =>
        setRuleActiveAction(projectId, rule.id, rule.version, !rule.active)
      }
      remove={(rule) => removeRuleAction(projectId, rule.id, rule.version)}
      loadRuns={(ruleId, after) =>
        loadRunsAction(workspaceId, projectId, ruleId, after)
      }
    />
  );
}
