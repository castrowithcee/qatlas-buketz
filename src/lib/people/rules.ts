import type { MentionPlace } from "@/lib/notifications/mentions";

/** What the browser and the server share. */

/** Of what somebody types to find a person. */
export const PEOPLE_TEXT_MAX_LENGTH = 200;
/** How many of those chosen last count. The browser remembers them. */
export const RECENT_PEOPLE_MAX = 8;
/** Places of one choice, see PeopleAt. */
export const PEOPLE_PLACES_MAX = 500;

/** Places by their ids, or those that count for a task in one of its projects. */
export type PeopleAt =
  { placeIds: string[] } | { projectId: string; taskId: string };

/**
 * From whom somebody chooses. Each is the rule of one kind of choice, and what is chosen is checked once
 * more by the operation that stores it.
 */
export type PeopleScope =
  /** Who sees one of the places: fields for a person and filters in projects, bases and apps. */
  | { kind: "viewers"; at: PeopleAt }
  /** Who may edit in one of them, and so can be responsible for a task. */
  | { kind: "assignees"; at: PeopleAt }
  | { kind: "mentionable"; at: MentionPlace }
  /** Members of a project, who can lead it. */
  | { kind: "project_lead"; projectId: string }
  /** Whom the projects of the team name as member, lead or in a field, to filter them by. */
  | { kind: "project_filter"; workspaceId: string }
  /** Whom the own tasks name in a field, and the account itself. */
  | { kind: "my_tasks_filter"; workspaceId: string }
  /** Who has access to any place that the actor sees, in all workspaces. */
  | { kind: "search_filter" }
  /** Who did something in person that the history of the base tells of. */
  | { kind: "base_history"; baseId: string }
  /** Who can get a role of their own in the place. */
  | { kind: "place_access"; placeId: string }
  /** Whom a page can be shared with. */
  | { kind: "page_share"; pageId: string }
  /** Who can be put on the list of those who alone may change it. */
  | { kind: "page_editors"; pageId: string }
  | { kind: "base_editors"; baseId: string }
  /** Who is not in the group yet. */
  | { kind: "group_member"; groupId: string }
  /** Who is in the group and does not lead it. */
  | { kind: "group_lead"; groupId: string }
  /** Who has no access of their own to the app. */
  | { kind: "app_access"; baseId: string; appId: string }
  /** With whose eyes the app can be looked at. */
  | { kind: "app_eyes"; appId: string }
  /** Who can take over projects or bases of a personal area. */
  | { kind: "handover"; workspaceId: string }
  /** Whom a channel can take in. */
  | { kind: "chat_channel"; workspaceId: string; channelId: string }
  /** Who is in a channel that the actor may read, to mention them there. */
  | { kind: "chat_member"; workspaceId: string; channelId: string }
  /** To whom the actor can write a direct message. The last ones are those it has written with. */
  | { kind: "chat_direct"; workspaceId: string }
  /** Whose personal area the actor may ask to inspect, without those who left the workspace. */
  | { kind: "inspection"; workspaceId: string };

export type FoundPerson = {
  id: string;
  name: string;
  /** Null unless the actor sees the address in this place, or typed it. */
  email: string | null;
  /** Those of the workspace that the actor sees, by name. */
  groups: { id: string; name: string }[];
  /** Guest of the workspace. Display only. */
  external: boolean;
};

/** Sort key of the last person of a page. Belongs to the same scope, text and people chosen last. */
export type PeopleCursor = { rank: number; name: string; id: string };

export type PeoplePage = {
  items: FoundPerson[];
  /** Where the next page starts; null on the last page. */
  next: PeopleCursor | null;
  /** On the first page without a text: those who came last, where the server knows it and not the browser. */
  recent?: string[];
};

export const NO_PEOPLE: PeoplePage = { items: [], next: null };

/**
 * The words of what somebody typed. Every one of them has to match. What has no letter or digit is one
 * word, so that it finds nobody rather than everybody.
 */
export function searchWords(text: string): string[] {
  const words = text
    .normalize("NFC")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  return words.length > 0 || !text.trim() ? words : [text.trim()];
}

/** Whether the database can take the text at all. */
export const isSearchable = (text: string): boolean =>
  text.length <= PEOPLE_TEXT_MAX_LENGTH && !text.includes("\0");
