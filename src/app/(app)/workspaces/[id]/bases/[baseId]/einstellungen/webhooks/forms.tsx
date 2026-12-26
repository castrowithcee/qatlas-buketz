"use client";

import { Check, Segmented } from "@/app/_ui/choice";
import {
  Choices,
  CreateWebhookForm as CreateForm,
  WebhookList as List,
  type WebhookBase,
  type WebhookKind,
} from "@/app/_ui/webhooks/forms";
import { pauseLabels } from "@/app/_ui/webhooks/labels";
import {
  BASE_WEBHOOK_EVENTS,
  type BaseWebhookEvent,
} from "@/lib/webhooks/rules";
import {
  changeWebhookAction,
  createWebhookAction,
  loadDeliveriesAction,
  removeWebhookAction,
  setActiveAction,
  testWebhookAction,
} from "./actions";
import { EVENT_LABELS } from "./labels";

export type WebhookView = WebhookBase & {
  events: BaseWebhookEvent[];
  /** Null for all tables. */
  tableIds: string[] | null;
};
type Input = {
  url: string;
  events: BaseWebhookEvent[];
  tableIds: string[] | null;
};

export type TableChoices = {
  /** Those a webhook can be given. */
  tables: { id: string; name: string }[];
  /** Names of those in the trash, as far as they are known. */
  trashed: Record<string, string>;
};

/** A table that a webhook has but the base does not offer is in the trash. */
function tableName({ tables, trashed }: TableChoices, id: string) {
  const live = tables.find((table) => table.id === id);
  if (live) return live.name;
  const name = trashed[id];
  return name ? `${name} (im Papierkorb)` : "Tabelle im Papierkorb";
}

const baseKind = (
  baseId: string,
  choices: TableChoices,
): WebhookKind<Input, WebhookView> => ({
  place: { name: "baseId", id: baseId },
  actions: {
    create: createWebhookAction,
    change: changeWebhookAction,
    setActive: setActiveAction,
    remove: (webhookId, version) =>
      removeWebhookAction(baseId, webhookId, version),
    test: (webhookId) => testWebhookAction(baseId, webhookId),
    load: (webhookId, after) => loadDeliveriesAction(baseId, webhookId, after),
  },
  pauseLabels: pauseLabels("die Base"),
  empty: { url: "", events: [], tableIds: null },
  inputOf: ({ url, events, tableIds }) => ({ url, events, tableIds }),
  fields: ({ url, events, tableIds }) => ({
    url: [url],
    events,
    tables: [tableIds === null ? "all" : "some"],
    tableIds: tableIds ?? [],
  }),
  choices: ({ events, tableIds }, state, webhook) => {
    // One in the trash stays offered to the webhook that has it.
    const offered = [
      ...new Set([
        ...choices.tables.map(({ id }) => id),
        ...(webhook?.tableIds ?? []),
      ]),
    ];
    return (
      <>
        <Choices legend="Ereignisse" name="events" state={state}>
          {BASE_WEBHOOK_EVENTS.map((event) => (
            <Check
              key={event}
              name="events"
              value={event}
              defaultChecked={events.includes(event)}
            >
              {EVENT_LABELS[event]}
            </Check>
          ))}
        </Choices>
        <Choices
          legend="Tabellen"
          name="tableIds"
          state={state}
          className="group/tables gap-2"
        >
          <Segmented
            label="Welche Tabellen"
            name="tables"
            compact
            options={[
              { id: "all", label: "Alle Tabellen" },
              { id: "some", label: "Einzelne" },
            ]}
            defaultValue={tableIds === null ? "all" : "some"}
          />
          <div className="flex flex-col group-has-[input[value=all]:checked]/tables:hidden">
            {offered.map((id) => (
              <Check
                key={id}
                name="tableIds"
                value={id}
                defaultChecked={tableIds?.includes(id) ?? false}
              >
                {tableName(choices, id)}
              </Check>
            ))}
          </div>
        </Choices>
      </>
    );
  },
  summary: ({ events, tableIds }) => (
    <>
      <p>Ereignisse: {events.map((event) => EVENT_LABELS[event]).join(", ")}</p>
      {tableIds?.length === 0 ? (
        <p>
          Keine Tabelle mehr: Von sich aus meldet der Webhook nichts mehr, bis
          du wieder Tabellen wählst.
        </p>
      ) : (
        <p className="break-words">
          Tabellen:{" "}
          {tableIds === null
            ? "Alle Tabellen"
            : tableIds.map((id) => tableName(choices, id)).join(", ")}
        </p>
      )}
    </>
  ),
});

export const CreateWebhookForm = ({
  baseId,
  choices,
}: {
  baseId: string;
  choices: TableChoices;
}) => <CreateForm kind={baseKind(baseId, choices)} />;

export const WebhookList = ({
  baseId,
  choices,
  selfId,
  webhooks,
}: {
  baseId: string;
  choices: TableChoices;
  selfId: string;
  webhooks: WebhookView[];
}) => (
  <List kind={baseKind(baseId, choices)} selfId={selfId} webhooks={webhooks} />
);
