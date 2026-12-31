/** Rules for notifications and how a mention is written. Without server code, so client components can use it too. */

/**
 * A mention in a comment is an inline link in Markdown, readable everywhere: [@Name](qatlas-one:account/<id>).
 * On a page and in the description of a task it is the object `mention` of the block format, in
 * Markdown :mention[Name]{account="<id>"}. Only the id counts. The name is whatever the author wrote,
 * so every view takes it from the account instead.
 */
export const MENTION_PREFIX = "qatlas-one:account/";
/** How it was written under the former name, see src/lib/former-name.ts. Texts that are stored or imported still hold it. */
const FORMER_MENTION_PREFIX = "buketz:account/";
export const MENTION_PREFIXES = [MENTION_PREFIX, FORMER_MENTION_PREFIX];
/** What a notification can tell of. As in app.notification. */
export const NOTIFICATION_EVENTS = [
  "mention",
  "assignment",
  "comment",
  "status",
  "new_task",
  "page_change",
  "deadline_near",
  "deadline_overdue",
  "automation",
  "token_expiry",
  "page_review",
  "chat_direct",
  "chat_mention",
  "chat_reply",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/**
 * What a notification tells of too, but nobody chooses: somebody looks into a personal area or asks to,
 * the rules for it get looser, and the area of a former member will be deleted. Only for a person, never
 * for a token.
 */
export const INSPECTION_EVENTS = [
  "inspection",
  "inspection_rule",
  "area_deletion",
] as const;
/** As these: an owner deleted the workspace or took it back. For all its owners. */
export const WORKSPACE_EVENTS = [
  "workspace_deleted",
  "workspace_restored",
] as const;
/**
 * The same for the domain of a public teamspace: its DNS record is missing, and it is served no longer.
 * For those who manage the teamspace.
 */
export const DOMAIN_EVENTS = ["domain_lost", "domain_ended"] as const;
/** The same for a public app that will soon take no more entries today. For those who manage its base. */
export const PUBLIC_APP_EVENTS = ["app_limit"] as const;
/** The same for much that somebody deleted, moved or exported in a short time. For the owners of the workspace. */
export const AUDIT_EVENTS = ["mass_action"] as const;
/** The same for an agent of the workspace whose responsible person has left. For the owners of the workspace. */
export const AGENT_EVENTS = ["agent_unattended"] as const;
/**
 * Every message of a chat channel, for whoever chose that at the channel instead of here. Never in the app, like direct
 * messages and replies: of the chat only mentions show in the list.
 */
export const CHAT_CHANNEL_EVENTS = ["chat_message"] as const;
export type ToldEvent =
  | NotificationEvent
  | (typeof INSPECTION_EVENTS)[number]
  | (typeof WORKSPACE_EVENTS)[number]
  | (typeof DOMAIN_EVENTS)[number]
  | (typeof PUBLIC_APP_EVENTS)[number]
  | (typeof AUDIT_EVENTS)[number]
  | (typeof AGENT_EVENTS)[number]
  | (typeof CHAT_CHANNEL_EVENTS)[number];

/**
 * Where an account wants to hear of an event. In the app chat_direct and chat_reply count in the number at the chat, all
 * others show in the list of notifications. The defaults are in app.notification_default. */
export type NotificationSetting<Event = NotificationEvent> = {
  event: Event;
  inApp: boolean;
  onPhone: boolean;
};
/** As in app.sign_up_push_device. */
export const MAX_PUSH_DEVICES = 10;
export const PUSH_DEVICE_NAME_MAX_LENGTH = 100;

/** Which reminder of a deadline it is. As in app.notification_task. */
export const DEADLINE_KINDS = ["tomorrow", "hour", "overdue"] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];

/** Which reminder of a page that is to be checked again it is. As in app.notification. */
export const REVIEW_KINDS = ["soon", "due"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

/** Whether an account wants to hear about an object. none: only what concerns itself. */
export const WATCH_STATES = ["watching", "muted", "none"] as const;
export type WatchState = (typeof WATCH_STATES)[number];
/** What can be watched. Each names its table. */
export const WATCHED_KINDS = ["task", "page", "project", "base_entry"] as const;
export type WatchedKind = (typeof WATCHED_KINDS)[number];

/** As in app.notify_mentions and app.tell_mentions. */
export const MAX_MENTIONS = 50;
/** As in the policies of app.notification. */
export const NOTIFICATION_DAYS = 90;
/** Where counting stops: more unread notifications than this are reported as this many. */
export const MAX_UNREAD_COUNT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id as the database writes it, null for what is none. */
export const mentionedAccountId = (value: unknown): string | null =>
  typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;

function idBehind(url: string, prefixes: string[]): string | null {
  const prefix = prefixes.find((it) => url.startsWith(it));
  return prefix === undefined
    ? null
    : mentionedAccountId(url.slice(prefix.length));
}

/** The id of the account that the address of a link mentions, null for any other address. */
export const mentionedAccount = (url: string): string | null =>
  idBehind(url, MENTION_PREFIXES);

/** The same for an agent, only in the chat: [@Name](qatlas-one:agent/<id>). */
export const AGENT_MENTION_PREFIX = "qatlas-one:agent/";
export const AGENT_MENTION_PREFIXES = [AGENT_MENTION_PREFIX, "buketz:agent/"];
export const mentionedAgent = (url: string): string | null =>
  idBehind(url, AGENT_MENTION_PREFIXES);

type Person = { id: string; name: string };
const label = ({ name }: Person) =>
  name.replace(/\s+/g, " ").replace(/[\\`*_[\]<>&~!|:]/g, "\\$&");

/** The mention of an account as Markdown, in a comment. */
export const mentionMarkdown = (person: Person): string =>
  `[@${label(person)}](${MENTION_PREFIX}${person.id})`;

/** The same of an agent, only in the chat. */
export const agentMentionMarkdown = (agent: Person): string =>
  `[@${label(agent)}](${AGENT_MENTION_PREFIX}${agent.id})`;

/** The same on a page or in a description. */
export const mentionDirective = (person: Person): string =>
  `:mention[${label(person)}]{account="${person.id}"}`;
