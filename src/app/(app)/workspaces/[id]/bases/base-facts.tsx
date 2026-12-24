import type { Column } from "@/app/_ui/data-table";
import type { WorkspaceBase } from "@/lib/bases";

/** What a list of bases shows beside the name. */

type Base = Pick<WorkspaceBase, "tables" | "entryCount">;

const number = (value: number) => value.toLocaleString("de-DE");
const counted = (count: number, one: string, many: string) =>
  `${number(count)} ${count === 1 ? one : many}`;

export const baseSubline = ({ tables, entryCount }: Base) =>
  `${counted(tables.length, "Tabelle", "Tabellen")}, ${counted(entryCount ?? 0, "Eintrag", "Einträge")}`;

export const BASE_COLUMNS: Column<Base>[] = [
  {
    key: "tables",
    title: "Tabellen",
    render: ({ tables }) => (
      <span className="line-clamp-2 wrap-anywhere">
        {tables.map(({ name }) => name).join(", ")}
      </span>
    ),
  },
  {
    key: "entries",
    title: "Einträge",
    render: ({ entryCount }) => (
      <span className="tabular-nums">{number(entryCount ?? 0)}</span>
    ),
  },
];
