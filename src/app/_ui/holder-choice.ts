/**
 * What a choice of a person or group gives, in the browser and on the server: the id of an account, that of a group behind
 * a word, or what somebody typed, such as an address.
 */
export type HolderChoice =
  | { kind: "user"; id: string }
  | { kind: "group"; id: string }
  | { kind: "typed"; text: string };

const GROUP = "group:";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const groupChoice = (id: string) => GROUP + id;

export function readHolder(chosen: string): HolderChoice {
  const text = chosen.trim();
  if (UUID.test(text)) return { kind: "user", id: text };
  const id = text.slice(GROUP.length);
  return text.startsWith(GROUP) && UUID.test(id)
    ? { kind: "group", id }
    : { kind: "typed", text };
}
