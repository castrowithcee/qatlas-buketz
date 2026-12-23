import {
  checkLiveAccess,
  checkLiveConnections,
  readLiveAgentChanges,
  readLiveChanges,
  readLiveContent,
  storeLiveChange,
  type LiveAccess,
} from "@/lib/pages";
import { collabTaskName } from "@/lib/pages/collab-protocol";
import {
  checkLiveDescription,
  checkLiveDescriptions,
  readLiveDescription,
  readLiveDescriptionAgentChanges,
  readLiveDescriptionChanges,
  storeLiveDescription,
} from "@/lib/tasks";

/** What can be open: the content of a page or the description of a task. */
export type DocumentKind = "page" | "task";

/** What a connection is for. Only the path of its address says so, no message can change it. */
export type Address = {
  kind: DocumentKind;
  /** Of the page or the task. */
  id: string;
  /** Of the document in the protocol, another one for each kind even if two have the same ID. */
  name: string;
};

const PATH =
  /^\/collab\/(tasks\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function readAddress(url: string): Address | null {
  const [, isTask, id] = PATH.exec(new URL(url).pathname) ?? [];
  if (!id) return null;
  return isTask
    ? { kind: "task", id, name: collabTaskName(id) }
    : { kind: "page", id, name: id };
}

/** For the log. */
export const idField = ({ kind, id }: Address) =>
  kind === "task" ? { taskId: id } : { pageId: id };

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
export const DOCUMENTS = { page: PAGES, task: TASKS };

export type OpenConnection = {
  accountId: string;
  sessionId: string;
  address: Address;
};

/** What connections may do now, in the order asked. */
export async function checkConnections(
  connections: OpenConnection[],
): Promise<LiveAccess[]> {
  const ofKind = (kind: DocumentKind) =>
    connections.filter(({ address }) => address.kind === kind);
  const [pages, tasks] = [ofKind("page"), ofKind("task")];
  const answers = new Map<OpenConnection, LiveAccess>();
  // Asked about nobody at all, the database still has to show that it answers.
  if (pages.length > 0 || tasks.length === 0) {
    const found = await checkLiveConnections(
      pages.map(({ address, ...who }) => ({ ...who, pageId: address.id })),
    );
    pages.forEach((it, n) => answers.set(it, found[n]!));
  }
  if (tasks.length > 0) {
    const found = await checkLiveDescriptions(
      tasks.map(({ address, ...who }) => ({ ...who, taskId: address.id })),
    );
    tasks.forEach((it, n) => answers.set(it, found[n]!));
  }
  return connections.map((it) => answers.get(it)!);
}
