import type { MentionPlace } from "@/lib/notifications/mentions";
import { mentionableAction } from "./actions";
import type { SearchPeople } from "./mention-field";

/** Whom a text of this page or task can mention, or one of a new task in the project. */
export const mentionsFrom =
  (kind: MentionPlace["kind"], id: string): SearchPeople =>
  (name) =>
    mentionableAction({ kind, id }, name);
