import type { Actor } from "@/lib/auth/actor";
import {
  checkLiveBoardAccess,
  checkLiveBoards,
  readLiveBoardAgentChanges,
} from "@/lib/boards";
import { BOARD_FORMAT } from "@/lib/boards/format";
import {
  checkLiveAccess,
  checkLiveConnections,
  readLiveAgentChanges,
  readLiveChanges,
  readLiveContent,
  storeLiveChange,
  type LiveAccess,
} from "@/lib/pages";
import { collabBoardName, collabTaskName } from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import {
  checkLiveDescription,
  checkLiveDescriptions,
  readLiveDescription,
  readLiveDescriptionAgentChanges,
  readLiveDescriptionChanges,
  storeLiveDescription,
} from "@/lib/tasks";
import { checkGuests, type GuestLiveAccess } from "./guests";

/** What can be open: the content of a page, the description of a task or a board. */
type DocumentKind = "page" | "task" | "board";

/** What a connection is for. Only the path of its address says so, no message can change it. */
type AddressOf<Kind extends DocumentKind> = {
  kind: Kind;
  /** Of the page, the task or the board. */
  id: string;
  /** Of the document in the protocol, another one for each kind even if two have the same ID. */
  name: string;
};
export type PageAddress = AddressOf<"page" | "task">;
export type BoardAddress = AddressOf<"board"> & {
  /** Of the link through which guests come. Without one the address is only for accounts. */
  guestLink?: string;
};
export type Address = PageAddress | BoardAddress;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATH = new RegExp(`^/collab/(?:(tasks|boards)/)?(${UUID})$`);
const GUEST_PATH = new RegExp(`^/collab/boards/(${UUID})/gast/(${UUID})$`);

export function readAddress(url: string): Address | null {
  const { pathname } = new URL(url);
  const [, board, guestLink] = GUEST_PATH.exec(pathname) ?? [];
  if (board) {
    return {
      kind: "board",
      id: board,
      name: collabBoardName(board),
      guestLink,
    };
  }
  const [, folder, id] = PATH.exec(pathname) ?? [];
  if (!id) return null;
  if (folder === "boards") {
    return { kind: "board", id, name: collabBoardName(id) };
  }
  return folder === "tasks"
    ? { kind: "task", id, name: collabTaskName(id) }
    : { kind: "page", id, name: id };
}

/** For the log. */
export const idField = ({ kind, id }: Address) => ({ [`${kind}Id`]: id });

const BOARD_TOKEN = /^(\d{1,9})(?::(\d{1,9}))?$/;

/**
 * What a browser signs in with, null when it knows another format. The cookie says who it is, which
 * leaves the token of the protocol for that.
 */
export function readToken(
  { kind }: Address,
  token: string,
): {
  /** Of the document of a board that the browser has, null for an empty one. */
  generation: number | null;
} | null {
  if (kind !== "board") {
    return token === String(FORMAT_VERSION) ? { generation: null } : null;
  }
  const [, format, generation] = BOARD_TOKEN.exec(token) ?? [];
  if (Number(format) !== BOARD_FORMAT) return null;
  return { generation: generation === undefined ? null : Number(generation) };
}

const PAGES = {
  checkAccess: checkLiveAccess,
  read: readLiveContent,
  readChanges: readLiveChanges,
  readAgentChanges: readLiveAgentChanges,
  store: storeLiveChange,
};
const TASKS: typeof PAGES = {
  checkAccess: checkLiveDescription,
  read: readLiveDescription,
  readChanges: readLiveDescriptionChanges,
  readAgentChanges: readLiveDescriptionAgentChanges,
  store: storeLiveDescription,
};
export const DOCUMENTS = {
  page: PAGES,
  task: TASKS,
  // The rest is asked for by OpenBoard itself, it also names the generation.
  board: {
    checkAccess: checkLiveBoardAccess,
    readAgentChanges: readLiveBoardAgentChanges,
  },
};

/** With whose rights something is read or stored: those of an account, or of a guest on the board. */
export type Reader = Actor | { guestSession: string; guestId: string };

type Who = { accountId: string; sessionId: string };
type MemberConnection = Who & { address: Address };
type GuestConnection = { guestSession: string; address: Address };
export type OpenConnection = MemberConnection | GuestConnection;
const isOfGuest = (it: OpenConnection): it is GuestConnection =>
  "guestSession" in it;
const isOfMember = (it: OpenConnection): it is MemberConnection =>
  !isOfGuest(it);

const CHECKS: Record<
  DocumentKind,
  (connections: (Who & { id: string })[]) => Promise<LiveAccess[]>
> = {
  page: (all) =>
    checkLiveConnections(all.map(({ id, ...who }) => ({ ...who, pageId: id }))),
  task: (all) =>
    checkLiveDescriptions(
      all.map(({ id, ...who }) => ({ ...who, taskId: id })),
    ),
  board: (all) =>
    checkLiveBoards(all.map(({ id, ...who }) => ({ ...who, boardId: id }))),
};

/** What connections may do now, in the order asked. */
export async function checkConnections(
  connections: OpenConnection[],
): Promise<(LiveAccess | GuestLiveAccess)[]> {
  const guests = connections.filter(isOfGuest);
  const byKind = Map.groupBy(
    connections.filter(isOfMember),
    ({ address }) => address.kind,
  );
  // Asked about nobody at all, the database still has to show that it answers.
  if (connections.length === 0) byKind.set("page", []);
  const answers = new Map<OpenConnection, LiveAccess | GuestLiveAccess>();
  for (const [kind, all] of byKind) {
    const found = await CHECKS[kind](
      all.map(({ address, ...who }) => ({ ...who, id: address.id })),
    );
    all.forEach((it, n) => answers.set(it, found[n]!));
  }
  if (guests.length > 0) {
    const found = await checkGuests(guests.map((it) => it.guestSession));
    guests.forEach((it, n) => answers.set(it, found[n]!));
  }
  return connections.map((it) => answers.get(it)!);
}
