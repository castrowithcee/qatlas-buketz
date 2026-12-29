import type { HistoryEntry } from "@/lib/tasks";
import type {
  AUTOMATION_EVENT,
  BaseWebhookEvent,
  TEST_EVENT,
  WEBHOOK_PAYLOAD_VERSION,
  WebhookEvent,
} from "./rules";

/**
 * What a receiver gets, version 1. The database writes it (app.webhook_payload,
 * app.base_webhook_payload), only the test comes from here. Receivers rely on it: a version only
 * gains fields, everything else is a new version.
 */

type Message<Type, Place, Data> = {
  version: typeof WEBHOOK_PAYLOAD_VERSION;
  /** The same in every attempt, also in the header webhook-id. */
  id: string;
  type: Type;
  /** When it happened, in UTC. */
  timestamp: string;
  data: Place & { actor: HistoryEntry["actor"] } & Data;
};
type Named = { id: string; name: string };
type InProject = { project: Named };
type InBase = { base: Named };

type TaskData = {
  /** As it was right after the change, or when the rule acted. */
  task: {
    id: string;
    title: string;
    status: { id: string; name: string; category: string };
  };
};

export type WebhookMessage =
  | Message<
      Exclude<WebhookEvent, "comment.created">,
      InProject,
      TaskData & {
        /** Fields and values as in the history of a task, an agent as its id. Empty for created, deleted and restored. */
        changes: { field: string; oldValue: unknown; newValue: unknown }[];
      }
    >
  | Message<
      "comment.created",
      InProject,
      TaskData & { comment: { id: string; body: string } }
    >
  /** The timestamp is that of what set the rule off, the actor the account it acts for. */
  | Message<
      typeof AUTOMATION_EVENT,
      InProject,
      TaskData & { automation: { id: string } }
    >
  | Message<typeof TEST_EVENT, InProject, object>;

type EntryData = {
  table: Named;
  /** As it was right after the change, or when the rule acted. The name is null when it is empty. */
  entry: { id: string; name: string | null };
};

export type EntryChange =
  /** The values as in an entry of the API, null for an empty one. */
  | { field: Named; oldValue: unknown; newValue: unknown }
  /** Of links and files, by their ids. hidden counts those that the account of the webhook does not see. */
  | {
      field: Named;
      added: string[];
      removed: string[];
      hidden: { added: number; removed: number };
    };

export type BaseWebhookMessage =
  | Message<
      Exclude<BaseWebhookEvent, "entry.commented">,
      InBase,
      EntryData & {
        /** Empty for created, deleted and restored. */
        changes: EntryChange[];
        /** The rule that made the change for the actor. */
        automation: { id: string } | null;
      }
    >
  | Message<
      "entry.commented",
      InBase,
      EntryData & { comment: { id: string; body: string } }
    >
  | Message<
      typeof AUTOMATION_EVENT,
      InBase,
      EntryData & { automation: { id: string } }
    >
  | Message<typeof TEST_EVENT, InBase, object>;
