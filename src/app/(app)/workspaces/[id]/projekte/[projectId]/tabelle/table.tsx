import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import type { Person } from "@/lib/tasks";
import { projectTablePath, taskPath } from "@/lib/auth/routes";
import type { ListGroup } from "../aufgaben/list-data";
import { ViewBar } from "../aufgaben/view-bar";
import {
  columnChoices,
  DEFAULT_VIEW,
  defaultColumns,
  moreQuery,
  sortOfColumn,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { Cell, type TableTask } from "./cells";
import { FieldsButton } from "./field-sheet";
import { EditedCell, EditedRow, TableEditor } from "./table-editor";

export type TableGroup = Omit<ListGroup, "tasks"> & { tasks: TableTask[] };

/** Columns beside the title that a phone shows. */
const PHONE_COLUMNS = 2;
// A phone has to fit, so words may break anywhere there; wider screens scroll instead.
const CELL =
  "px-2 py-2 text-left align-top break-words hyphens-auto max-md:wrap-anywhere";
const ROW = "border-line border-b";
/** By position beside the title. With large text a phone has room for one column only. */
const onPhone = (index: number) =>
  index >= PHONE_COLUMNS
    ? "max-md:hidden"
    : index > 0
      ? "max-md:@max-[16rem]:hidden"
      : "";

/** A row across the whole table. Hidden columns must not count on a phone, hence two cells. */
function WideRow({
  columns,
  children,
  heading = false,
}: {
  columns: number;
  children: React.ReactNode;
  heading?: boolean;
}) {
  const Tag = heading ? "th" : "td";
  const rest = columns - PHONE_COLUMNS;
  const fill = heading ? "bg-active" : "";
  return (
    <tr className="border-line border-b">
      <Tag
        scope={heading ? "rowgroup" : undefined}
        colSpan={1 + Math.min(columns, 1)}
        className={`${CELL} ${heading ? "bg-active font-semibold" : ""}`}
      >
        {children}
      </Tag>
      {/* Further cells, so that hidden columns do not count on a phone. */}
      {columns > 1 && <td className={`${onPhone(1)} ${fill}`} />}
      {rest > 0 && <td colSpan={rest} className={`max-md:hidden ${fill}`} />}
    </tr>
  );
}

/** The tasks of the project as a table with the columns the address asks for. */
export function TaskTable({
  workspaceId,
  projectId,
  groups,
  source,
  options,
  more,
  members,
}: {
  workspaceId: string;
  projectId: string;
  groups: TableGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** The people a task can name; null when the actor may not change tasks. */
  members: Person[] | null;
}) {
  const path = projectTablePath(workspaceId, projectId);
  const choices = columnChoices(source);
  const columns = (options.fields ?? defaultColumns(source)).flatMap(
    (id) => choices.find((choice) => choice.id === id) ?? [],
  );
  const archived = source.fields.flatMap((field) =>
    field.archived ? `feld.${field.fieldId}` : [],
  );
  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="text-lg font-semibold">Tabelle</h2>
      <ViewBar
        path={path}
        source={source}
        options={options}
        reset={{
          ...DEFAULT_VIEW,
          columns: options.columns,
          fields: options.fields,
        }}
        grouping
        empty={groups.every(({ count }) => count === 0)}
      >
        <FieldsButton
          path={path}
          source={source}
          options={options}
          columns={columns.map(({ id }) => id)}
        />
      </ViewBar>
      {columns.length > 1 && (
        <p className="text-muted text-sm md:hidden">
          Hier stehen nur die ersten Spalten. Unter „Felder“ wählst du, welche
          das sind.
        </p>
      )}
      <TableEditor
        workspaceId={workspaceId}
        projectId={projectId}
        source={source}
        members={members}
      >
        <table className="w-full table-fixed border-collapse text-sm md:table-auto">
          <caption className="sr-only">Aufgaben des Projekts</caption>
          <thead>
            <tr className="border-line border-b">
              <th
                scope="col"
                className={`${CELL} ${columns.length > 0 ? "max-md:w-2/5 max-md:@max-[16rem]:w-1/2" : ""}`}
              >
                <span className="min-h-target flex items-center md:min-w-56">
                  Titel
                </span>
              </th>
              {columns.map(({ id, name }, index) => {
                const sort = sortOfColumn(source, id);
                const sorted = sort !== null && options.sort === sort;
                return (
                  <th
                    key={id}
                    scope="col"
                    aria-sort={
                      sorted
                        ? options.descending
                          ? "descending"
                          : "ascending"
                        : undefined
                    }
                    className={`${CELL} ${onPhone(index)}`}
                  >
                    {sort ? (
                      <Link
                        href={
                          path +
                          viewQuery({
                            ...options,
                            sort,
                            descending: sorted && !options.descending,
                          })
                        }
                        scroll={false}
                        className="min-h-target flex items-center gap-1 underline md:min-w-28"
                      >
                        {name}
                        {sorted && (
                          <Icon
                            name="chevron"
                            className={`size-4 ${options.descending ? "" : "rotate-180"}`}
                          />
                        )}
                      </Link>
                    ) : (
                      <span className="min-h-target flex items-center md:min-w-28">
                        {name}
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.key}>
              {options.group !== "keine" && (
                <WideRow columns={columns.length} heading>
                  {`${group.name} (${group.count})`}
                </WideRow>
              )}
              {group.tasks.map((task) => {
                const cells = (
                  <>
                    <th scope="row" className={`${CELL} font-normal`}>
                      <Link
                        href={taskPath(workspaceId, projectId, task.id)}
                        scroll={false}
                        data-cell={`${task.id}:titel`}
                        className="min-h-target flex flex-wrap items-center underline"
                      >
                        {task.incomplete && <IncompleteMark />}
                        {task.milestone && <MilestoneMark />}
                        {task.title}
                      </Link>
                    </th>
                    {columns.map(({ id }, index) => {
                      const value = (
                        <Cell column={id} task={task} source={source} />
                      );
                      return (
                        <td key={id} className={`${CELL} ${onPhone(index)}`}>
                          {members && !archived.includes(id) ? (
                            <EditedCell column={id}>{value}</EditedCell>
                          ) : (
                            <div
                              data-cell={`${task.id}:${id}`}
                              className="min-h-target flex items-center"
                            >
                              <span>{value}</span>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </>
                );
                return members ? (
                  <EditedRow key={task.id} task={task} className={ROW}>
                    {cells}
                  </EditedRow>
                ) : (
                  <tr key={task.id} className={ROW}>
                    {cells}
                  </tr>
                );
              })}
              {group.more && (
                <WideRow columns={columns.length}>
                  <Link
                    href={path + moreQuery(options, more, group.key)}
                    scroll={false}
                    aria-label={`Weitere Aufgaben laden: ${group.name}`}
                    className={buttonClass()}
                  >
                    Weitere laden
                  </Link>
                </WideRow>
              )}
            </tbody>
          ))}
        </table>
      </TableEditor>
    </section>
  );
}
