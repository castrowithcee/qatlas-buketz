import { RECENT_PEOPLE_MAX } from "@/lib/people/rules";

/** What the browser remembers of people. */

export type PersonName = { id: string; name: string };

/**
 * Names that the page learned since it was loaded, of those who were chosen or whom further entries name: a value shows
 * them before the server tells them.
 */
const names = new Map<string, string>();

export const noteName = ({ id, name }: PersonName) => void names.set(id, name);

/** The name of an account that the page may not know. The server has none. */
export const pickedName = (id: string) => names.get(id) ?? "Unbekannte Person";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Outside of a workspace all of them share one list. */
const keyOf = (accountId: string) => {
  const [, workspace = ""] =
    /^\/workspaces\/([^/]+)/.exec(window.location.pathname) ?? [];
  return `qatlas-one:people:${accountId}:${workspace.toLowerCase()}`;
};

/** The ids of those the account chose last in this workspace, the latest first. */
export function recentPeople(accountId: string): string[] {
  try {
    const kept: unknown = JSON.parse(
      localStorage.getItem(keyOf(accountId)) ?? "[]",
    );
    return Array.isArray(kept)
      ? kept
          .filter((id) => typeof id === "string" && UUID.test(id))
          .slice(0, RECENT_PEOPLE_MAX)
      : [];
  } catch {
    // Storage is blocked or holds something else.
    return [];
  }
}

export function rememberPerson(accountId: string, id: string) {
  const others = recentPeople(accountId).filter((one) => one !== id);
  try {
    localStorage.setItem(
      keyOf(accountId),
      JSON.stringify([id, ...others].slice(0, RECENT_PEOPLE_MAX)),
    );
  } catch {
    // Without storage nothing is remembered.
  }
}
