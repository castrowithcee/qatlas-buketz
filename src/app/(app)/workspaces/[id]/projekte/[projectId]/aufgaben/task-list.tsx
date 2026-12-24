import type { ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { ColorDot } from "@/app/_ui/color";
import { fieldOf } from "@/app/_ui/display-options";
import { Icon } from "@/app/_ui/icons";
import { statusMark, StatusSign } from "@/app/_ui/status";
import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "./arrange";
import type { ListGroup } from "./list-data";
import { movable, moveChoices, sectionPlaces } from "./move-target";
import { NewTaskLink, NewTaskProvider, type NewTaskTarget } from "./new-task";
import { NewTaskRows } from "./new-task-rows";
import { projectOf, statusProjects, type TaskPlace } from "./place";
import { presetsOf } from "./presets";
import { NewSection, SectionMenu } from "./section-controls";
import { TaskDragArea } from "./project-move";
import { ProjectMoves } from "./project-moves";
import { StatusChangeProvider } from "./status-change";
import { TaskGroup } from "./task-group";
import { TaskMenus } from "./task-menus";
import type { QuickAddOptions } from "./values";
import { NoTasks } from "./no-tasks";
import { moreQuery, type ViewOptions, type ViewSource } from "./view-options";

/** What stands for a group beside its name. */
function signOf(
  source: ViewSource,
  by: string,
  { value, name }: ListGroup,
): ReactNode {
  if (typeof value !== "string") return null;
  if (by === "status") {
    const category = source.statuses.find(({ id }) => id === value)?.category;
    return (
      category && (
        <StatusSign mark={statusMark(source.statuses, value, category)} />
      )
    );
  }
  if (by === "projekt") {
    const color = source.projects?.find(({ id }) => id === value)?.color;
    return color ? (
      <ColorDot color={color} />
    ) : (
      <Icon name="projects" className="text-muted size-4" />
    );
  }
  return by === "zustaendig" ||
    fieldOf(source.fields, by)?.type === "person" ? (
    <Avatar name={name} id={value} />
  ) : null;
}

/** The area around the groups. With the list it reaches into the margin, where the handles are. */
const AREA = "-ml-4 flex flex-col pl-4 md:-ml-6 md:pl-6";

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
  const people = at.projectId === null ? [] : projectOf(at, {}).members;
  const targets = groups.flatMap(({ key, name, value }): NewTaskTarget[] => {
    const presets = quickAdd && presetsOf(options, source, people, value);
    return presets
      ? [{ key, name: options.group === "keine" ? "" : name, presets }]
      : [];
  });
  const list = groups.map((group) => {
    const place = places.find(({ id }) => id === group.value);
    return (
      <TaskGroup
        key={group.key}
        place={at}
        group={group}
        source={source}
        target={targets.find(({ key }) => key === group.key)}
        heading={options.group !== "keine"}
        sign={signOf(source, options.group, group)}
        project={options.group === "projekt" ? String(group.value) : undefined}
        byStatus={options.group === "status"}
        isSection={bySection}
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
  const content =
    bySection && quickAdd ? (
      <ArrangeProvider
        projectId={at.projectId!}
        versions={versions}
        className={AREA}
      >
        {list}
        <NewSection />
      </ArrangeProvider>
    ) : (
      <TaskDragArea className={AREA}>{list}</TaskDragArea>
    );
  const presets = presetsOf({ ...options, group: "keine" }, source, people)!;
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
          <TaskMenus place={at} source={source}>
            {quickAdd ? (
              <NewTaskProvider
                workspaceId={at.workspaceId}
                projectId={at.projectId!}
                options={quickAdd}
                targets={targets}
                fallback={presets}
                shown={groups.flatMap(({ tasks }) => tasks.map(({ id }) => id))}
              >
                <ul className="empty:hidden">
                  <NewTaskRows group={null} />
                </ul>
                {targets.length === 0 && (
                  <NewTaskLink target={{ key: "", name: "", presets }} />
                )}
                {content}
              </NewTaskProvider>
            ) : (
              content
            )}
          </TaskMenus>
        </StatusChangeProvider>
      </ProjectMoves>
    </section>
  );
}
