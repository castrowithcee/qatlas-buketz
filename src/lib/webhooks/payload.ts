import type { HistoryEntry } from "@/lib/tasks";
import type {
  TEST_EVENT,
  WEBHOOK_PAYLOAD_VERSION,
  WebhookEvent,
} from "./rules";

/**
 * What a receiver gets, version 1. The database writes it (app.webhook_payload), only the test comes
 * from here. Receivers rely on it: a version only gains fields, everything else is a new version.
 */

type Message<Type, Data> = {
  version: typeof WEBHOOK_PAYLOAD_VERSION;
  /** The same in every attempt, also in the header webhook-id. */
  id: string;
  type: Type;
  /** When it happened, in UTC. */
  timestamp: string;
  data: {
    project: { id: string; name: string };
    actor: HistoryEntry["actor"];
  } & Data;
};

type TaskData = {
  /** As it was right after the change. */
  task: {
    id: string;
    title: string;
    status: { id: string; name: string; category: string };
  };
};

export type WebhookMessage =
  | Message<
      Exclude<WebhookEvent, "comment.created">,
      TaskData & {
        /** Fields and values as in the history of a task. Empty for created, deleted and restored. */
        changes: { field: string; oldValue: unknown; newValue: unknown }[];
      }
    >
  | Message<
      "comment.created",
      TaskData & { comment: { id: string; body: string } }
    >
  | Message<typeof TEST_EVENT, object>;
