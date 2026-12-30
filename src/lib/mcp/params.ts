import { z } from "zod";

/** What the tools that read and those that change share. */

export type Row = Record<string, unknown>;

export const id = (description: string) => z.uuid().meta({ description });
export const idList = (description: string) =>
  z.array(z.uuid()).min(1).max(50).optional().meta({ description });
export const task = z
  .union([z.uuid(), z.string().regex(/^[A-Za-z0-9]{2,6}-[1-9]\d{0,8}$/)])
  .meta({ description: "Id of the task, or its short id such as WEB-12." });

/** Which tasks can be next in turn. */
export const taskFilters = {
  projects: idList("Only tasks of these projects."),
  types: idList("Only tasks of these types."),
  labels: idList("Only tasks with one of these labels."),
  assignees: z
    .array(z.union([z.enum(["me", "none"]), z.uuid()]))
    .min(1)
    .max(50)
    .optional()
    .meta({
      description:
        "Only tasks assigned to these accounts: me for that of your user, none for nobody, or an account id.",
    }),
  agents: z
    .array(z.enum(["me", "none"]))
    .min(1)
    .max(2)
    .optional()
    .meta({
      description:
        "me: only tasks that are for you, none: only those without an agent. Default both. Those for another agent never come.",
    }),
};

const isEmpty = (value: unknown) =>
  value === null ||
  value === "" ||
  (typeof value === "object" && Object.keys(value!).length === 0);
/** Without what holds nothing. */
export const filled = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => !isEmpty(value)),
  );

export type Named = { id: string; name: string };
type Account = {
  tokenName: string | null;
  account: (Named & { workspaceAgent?: true }) | null;
};
/** Who wrote something. */
export type Author =
  ({ type: "agent" | "account" } & Account) | { type: "import"; name: string };
export const nameOf = (author: Author) => {
  if (author.type === "import") return `${author.name} (imported)`;
  if (author.account?.workspaceAgent)
    return `${author.tokenName} (agent of the workspace)`;
  const account = author.account?.name ?? "";
  return author.type === "agent"
    ? `${author.tokenName} (agent of ${account})`
    : account;
};
