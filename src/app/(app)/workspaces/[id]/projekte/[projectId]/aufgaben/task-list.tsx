import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "./arrange";
import type { ListGroup } from "./list-data";
import { movable, moveChoices, sectionPlaces } from "./move-target";
import { statusProjects, type TaskPlace } from "./place";
import { NewSection, SectionMenu } from "./section-controls";
import { TaskDragArea } from "./project-move";
import { ProjectMoves } from "./project-moves";
import { StatusChangeProvider } from "./status-change";
import { TaskGroup } from "./task-group";
import type { QuickAddOptions } from "./values";
import { NoTasks } from "./no-tasks";
import { moreQuery, type ViewOptions, type ViewSource } from "./view-options";

/** The tasks of a page in the display the address asks for. */
export function TaskList({
  place: at,
  groups,
  source,
  options,
  more,
  quickAdd = null,
  sections = [],
}: {
  place: TaskPlace;
  groups: ListGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Of the project of the page; null when tasks cannot be added here. */
  quickAdd?: QuickAddOptions | null;
  sections?: Section[];
}) {
  const bySection = options.group === "abschnitt";
  const moving = quickAdd !== null && movable(options);
  const versions = moving
    ? Object.fromEntries(
        groups.flatMap(({ tasks }) =>
          tasks.map((task) => [task.id, task.placementVersion]),
        ),
      )
    : null;
  const places = sectionPlaces(sections);
  const list = groups.map((group) => {
    const place = places.find(({ id }) => id === group.value);
    return (
      <TaskGroup
        key={group.key}
        place={at}
        group={group}
        source={source}
        quickAdd={quickAdd}
        heading={options.group !== "keine"}
        project={options.group === "projekt" ? String(group.value) : undefined}
        section={bySection ? (group.value as string | null) : undefined}
        menu={quickAdd && place && <SectionMenu {...place} />}
        movesOf={
          moving
            ? (taskId) => moveChoices(groups, sections, group.key, taskId)
            : undefined
        }
        moreHref={at.path + moreQuery(options, more, group.key)}
      />
    );
  });
  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="sr-only">Aufgaben</h2>
      {groups.every(({ count }) => count === 0) && (
        <NoTasks options={options} narrowed={at.projectId === null} />
      )}
      <ProjectMoves
        place={at}
        groups={groups}
        byProject={options.group === "projekt"}
      >
        <StatusChangeProvider projectId={statusProjects(at, groups)}>
          {bySection && quickAdd ? (
            <ArrangeProvider projectId={at.projectId!} versions={versions}>
              {list}
              <NewSection />
            </ArrangeProvider>
          ) : (
            <TaskDragArea className="flex flex-col gap-2">{list}</TaskDragArea>
          )}
        </StatusChangeProvider>
      </ProjectMoves>
    </section>
  );
}
