"use client";

import { Check } from "@/app/_ui/choice";
import {
  Choices,
  CreateWebhookForm as CreateForm,
  WebhookList as List,
  type WebhookBase,
  type WebhookKind,
} from "@/app/_ui/webhooks/forms";
import { pauseLabels } from "@/app/_ui/webhooks/labels";
import { WEBHOOK_EVENTS, type WebhookEvent } from "@/lib/webhooks/rules";
import {
  changeWebhookAction,
  createWebhookAction,
  loadDeliveriesAction,
  removeWebhookAction,
  setActiveAction,
  testWebhookAction,
} from "./actions";
import { EVENT_LABELS } from "./labels";

export type WebhookView = WebhookBase & { events: WebhookEvent[] };
type Input = { url: string; events: WebhookEvent[] };

const projectKind = (projectId: string): WebhookKind<Input, WebhookView> => ({
  place: { name: "projectId", id: projectId },
  actions: {
    create: createWebhookAction,
    change: changeWebhookAction,
    setActive: setActiveAction,
    remove: (webhookId, version) =>
      removeWebhookAction(projectId, webhookId, version),
    test: (webhookId) => testWebhookAction(projectId, webhookId),
    load: (webhookId, after) =>
      loadDeliveriesAction(projectId, webhookId, after),
  },
  pauseLabels: pauseLabels("das Projekt"),
  empty: { url: "", events: [] },
  inputOf: ({ url, events }) => ({ url, events }),
  fields: ({ url, events }) => ({ url: [url], events }),
  choices: ({ events }, state) => (
    <Choices legend="Ereignisse" name="events" state={state}>
      {WEBHOOK_EVENTS.map((event) => (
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
  ),
  summary: ({ events }) => (
    <p>Ereignisse: {events.map((event) => EVENT_LABELS[event]).join(", ")}</p>
  ),
});

export const CreateWebhookForm = ({ projectId }: { projectId: string }) => (
  <CreateForm kind={projectKind(projectId)} />
);

export const WebhookList = ({
  projectId,
  selfId,
  webhooks,
}: {
  projectId: string;
  selfId: string;
  webhooks: WebhookView[];
}) => (
  <List kind={projectKind(projectId)} selfId={selfId} webhooks={webhooks} />
);
