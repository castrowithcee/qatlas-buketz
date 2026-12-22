import Link from "next/link";
import { projectPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { FilterLinks } from "@/app/_ui/filter";
import type { ListGroup } from "./list-data";
import { NewTaskButton } from "./new-task-button";
import { TaskGroup } from "./task-group";
import type { QuickAddOptions } from "./values";
import {
  activeFilters,
  resetQuery,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";
import { ViewButton } from "./view-sheet";

/** Address parameter that names a group once per further page of it. */
export const MORE_PARAM = "mehr";

/** The tasks of the project page in the display the address asks for. */
export function TaskList({
  workspaceId,
  projectId,
  groups,
  source,
  options,
  more,
  quickAdd,
}: {
  workspaceId: string;
  projectId: string;
  groups: ListGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Null when the actor may not add or change tasks. */
  quickAdd: QuickAddOptions | null;
}) {
  const path = projectPath(workspaceId, projectId);
  const moreHref = (key: string) =>
    path +
    viewQuery(
      options,
      new URLSearchParams([...more, key].map((one) => [MORE_PARAM, one])),
    );
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Aufgaben</h2>
      <div className="flex flex-wrap items-center gap-2">
        <ViewButton path={path} source={source} options={options} />
        {viewQuery(options) !== "" && (
          <Link
            href={path + resetQuery()}
            scroll={false}
            className={buttonClass("quiet")}
          >
            Zurücksetzen
          </Link>
        )}
      </div>
      <FilterLinks
        items={activeFilters(options, source).map(
          ({ key, value, name, query }) => ({
            key: `${key}:${value}`,
            name,
            href: path + query,
          }),
        )}
      />
      {groups.every(({ count }) => count === 0) && (
        <p className="text-muted text-sm">
          {Object.keys(options.filters).length > 0
            ? "Keine passenden Aufgaben."
            : "Keine Aufgaben."}
        </p>
      )}
      {groups.map((group) => (
        <TaskGroup
          key={group.key}
          workspaceId={workspaceId}
          projectId={projectId}
          group={group}
          source={source}
          quickAdd={quickAdd}
          heading={options.group !== "keine"}
          section={
            options.group === "abschnitt"
              ? (group.value as string | null)
              : undefined
          }
          moreHref={moreHref(group.key)}
        />
      ))}
      {quickAdd && (
        <NewTaskButton
          workspaceId={workspaceId}
          projectId={projectId}
          options={quickAdd}
          sections={source.sections}
        />
      )}
    </section>
  );
}
