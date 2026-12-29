import type { MentionPlace } from "@/lib/notifications/mentions";
import { findPeopleAction } from "../people-actions";
import type { SearchPeople } from "./mention-field";

/** Whom a text of this page or task can mention, or one of a new task in the project. */
export const mentionsFrom =
  (kind: MentionPlace["kind"], id: string): SearchPeople =>
  async (text, recent) => {
    const scope = { kind: "mentionable" as const, at: { kind, id } };
    const { items } = await findPeopleAction(scope, { text, recent });
    return items.map(({ id, name, groups }) => ({
      ...{ id, name },
      detail: groups.map((group) => group.name).join(", "),
    }));
  };
