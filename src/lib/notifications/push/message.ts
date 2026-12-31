import { openNotificationPath } from "@/lib/auth/routes";
import { actorLabel } from "@/lib/tasks/actor-label";
import type { Notification } from "../index";
import { notificationText } from "../text";

/**
 * What a device gets. The service worker shows it as it is, with the id as its tag, so that a newer
 * state of the same notification takes the place of the older one.
 */
export type PushMessage = {
  /** Of the notification, or of the channel or thread of the chat: of each of these a phone shows only the last one. */
  id: string;
  /** Who acted, or the name of the app when the account may not know. */
  title: string;
  /** What happened to what. Never anything of the text of a comment, a task or a page. */
  body: string;
  /** Path on this instance to open on a tap, see openNotificationPath. */
  url: string;
  /** What the symbol of the app shows from now on, see countBadge. */
  badge?: number;
};

/**
 * Nine titles at most, a name and the rest stay below the 4 KB that every push service accepts, also
 * with four bytes for each character.
 */
const MAX_NAME = 80;

function clip(text: string): string {
  const characters = [...text];
  return characters.length > MAX_NAME
    ? `${characters.slice(0, MAX_NAME - 1).join("")}…`
    : text;
}
const clipped = (text: string | null) => text && clip(text);

/** timeZone: of the account, for a text that names a day. */
export function pushMessage(
  item: Notification,
  timeZone?: string,
): PushMessage {
  return {
    id: item.chat ? (item.chat.threadId ?? item.chat.channelId) : item.id,
    title: item.actor ? clip(actorLabel(item.actor)) : "Qatlas One",
    body: notificationText(
      {
        ...item,
        taskTitle: clipped(item.taskTitle),
        pageTitle: clipped(item.pageTitle),
        projectName: clipped(item.projectName),
        // A reason is told in the app and by mail, not on a locked screen.
        inspection: item.inspection && { ...item.inspection, reason: null },
        workspace: item.workspace && {
          ...item.workspace,
          name: clip(item.workspace.name),
        },
        // The name of a deleted place is the title of something deleted, which a locked screen does not show.
        alert: item.alert && {
          ...item.alert,
          place:
            item.alert.place?.state === "available"
              ? { ...item.alert.place, name: clip(item.alert.place.name) }
              : null,
        },
        baseEntryName: clipped(item.baseEntryName),
        baseName: clipped(item.baseName),
        chat: item.chat && {
          ...item.chat,
          channelName: clip(item.chat.channelName),
        },
        deadlines:
          item.deadlines?.map((entry) => ({
            ...entry,
            title: clip(entry.title),
          })) ?? null,
      },
      timeZone,
    ),
    url: openNotificationPath(item.id),
  };
}

const HOUR_S = 3600;
export const DAY_S = 24 * HOUR_S;

/** Seconds for which it is worth telling: "due in an hour" is wrong after that hour. */
export const pushLifetime = ({ deadlines }: Notification): number =>
  deadlines?.every(({ kind }) => kind === "hour") ? HOUR_S : DAY_S;
