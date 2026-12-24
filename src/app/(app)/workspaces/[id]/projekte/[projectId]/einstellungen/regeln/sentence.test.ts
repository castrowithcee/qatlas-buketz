import { describe, expect, it } from "vitest";
import {
  AUTOMATION_PAUSE_REASONS,
  CANCEL_REASONS,
  FAILURE_REASONS,
  NOTHING_TO_DO,
} from "@/lib/automations/rules";
import {
  actionText,
  pauseText,
  ruleFields,
  runText,
  triggerText,
  type RuleContext,
} from "./sentence";

const context: RuleContext = {
  fields: ruleFields({
    statuses: [{ id: "s", name: "Erledigt" }],
    types: [],
    labels: [{ id: "l", name: "Eilt" }],
    assignable: [{ id: "a", name: "Anna" }],
    people: [{ id: "a", name: "Anna" }],
    custom: [
      {
        fieldId: "f",
        name: "Freigabe",
        type: "checkbox",
        archived: false,
        options: [],
      },
    ],
  }),
  projects: [{ id: "p", name: "Relaunch" }],
  people: [{ id: "a", name: "Anna" }],
  webhooks: [{ id: "w", name: "https://example.org/x" }],
};

describe("triggerText", () => {
  it.each([
    [{ type: "task.created" }, "Aufgabe angelegt"],
    [{ type: "task.deadline_reached" }, "Deadline erreicht"],
    [{ type: "task.status_changed" }, "Status geändert"],
    [{ type: "task.status_changed", value: "s" }, "Status wird „Erledigt“"],
    [
      { type: "task.field_changed", field: "priority", value: "urgent" },
      "Priorität wird „Dringend“",
    ],
    [
      { type: "task.field_changed", field: "labels", value: "l" },
      "Etiketten bekommt „Eilt“",
    ],
    [
      { type: "task.field_changed", field: "assignee", value: null },
      "Zuständig geleert",
    ],
    [
      { type: "task.field_changed", field: "customFields.f", value: true },
      "Freigabe wird „Ja“",
    ],
    [
      { type: "task.field_changed", field: "customFields.gone", value: "x" },
      "Gelöschtes Feld wird „Unbekannt“",
    ],
  ] as const)("%o", (trigger, text) => {
    expect(triggerText(trigger, context)).toBe(text);
  });
});

describe("actionText", () => {
  it.each([
    [
      { type: "set_field", field: "priority", value: "urgent" },
      "Priorität auf „Dringend“ setzen",
    ],
    [{ type: "set_field", field: "labels", value: [] }, "Etiketten leeren"],
    [
      { type: "set_field", field: "customFields.gone", value: null },
      "Gelöschtes Feld leeren",
    ],
    [
      { type: "create_task", projectId: "p", title: "{Name} prüfen" },
      "Aufgabe „{Name} prüfen“ in Relaunch anlegen",
    ],
    [
      { type: "create_task", projectId: null, title: "T" },
      "Aufgabe „T“ in einem Projekt anlegen, das du nicht siehst",
    ],
    [{ type: "notify", accountId: null }, "Zuständige Person benachrichtigen"],
    [{ type: "notify", accountId: "a" }, "Anna benachrichtigen"],
    [
      { type: "notify", accountId: "gone" },
      "Eine Person ohne Zugriff auf das Projekt benachrichtigen",
    ],
    [
      { type: "call_webhook", webhookId: "w" },
      "Webhook „https://example.org/x“ auslösen",
    ],
    [
      { type: "call_webhook", webhookId: null },
      "Einen Webhook auslösen, den du nicht siehst",
    ],
  ] as const)("%o", (action, text) => {
    expect(actionText(action, context)).toBe(text);
  });
});

describe("reasons", () => {
  it("has words for every reason", () => {
    for (const reason of [
      ...AUTOMATION_PAUSE_REASONS,
      ...CANCEL_REASONS,
      ...FAILURE_REASONS,
      ...NOTHING_TO_DO,
    ]) {
      expect(runText({ status: "failed", reason }).reason).toBeTruthy();
    }
  });

  it("names the person who lost the right, and nothing for one switched off by hand", () => {
    expect(pauseText("access_lost", "Tarek")).toBe(
      "Tarek verwaltet dieses Projekt nicht mehr",
    );
    expect(pauseText("manual", "Tarek")).toBeNull();
  });

  it("tells waiting, retrying and idle runs apart", () => {
    expect(runText({ status: "waiting", reason: null }).result).toBe("Wartet");
    expect(runText({ status: "waiting", reason: "error" }).result).toBe(
      "Wird wiederholt",
    );
    expect(runText({ status: "done", reason: "unchanged" }).result).toBe(
      "Nichts zu tun",
    );
  });
});
