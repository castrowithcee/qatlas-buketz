import type { ComponentProps, ReactNode } from "react";
import { namedChoices } from "@/app/_ui/named-choices";
import { ChosenChips } from "@/app/_ui/page-choice";
import { hasOptions } from "@/lib/fields/value";
import { Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { fieldOf, namedEntries, type Choice } from "@/app/_ui/display-options";
import { formatFieldValue } from "@/app/_ui/field-value";
import { Icon } from "@/app/_ui/icons";
import { Progress } from "@/app/_ui/progress";
import { Sign } from "@/app/_ui/symbol";
import type { Color } from "@/lib/catalogs/rules";
import type { OverviewProject } from "@/lib/projects";
import { isTargetOverdue } from "@/lib/projects/overview-rules";
import { shortDate } from "./[projectId]/aufgaben/values";
import { Empty, PersonName } from "./[projectId]/tabelle/cells";
import type { ProjectSource } from "./view-options";

/** What table and board show of a project beside its name. */

type Props = { project: OverviewProject; source: ProjectSource };

const TONES: Record<Color, ComponentProps<typeof Chip>["tone"]> = {
  gray: "neutral",
  red: "negative",
  pink: "negative",
  orange: "notice",
  yellow: "notice",
  green: "positive",
  teal: "positive",
  blue: "accent",
  purple: "accent",
};

export function ProjectSign({
  project: { id, color },
}: {
  project: Pick<OverviewProject, "id" | "color">;
}) {
  return <Sign kind="project" id={id} color={color} />;
}

export function ProjectStatus({ project, source }: Props) {
  const status = source.statuses.find(({ id }) => id === project.statusId);
  if (!status) {
    return (
      <span className="max-md:hidden">
        <Empty />
      </span>
    );
  }
  return (
    <Chip tone={status.color && TONES[status.color]}>
      {namedEntries([status])[0]!.name}
    </Chip>
  );
}

export function ProjectProgress({
  project,
}: {
  project: Pick<OverviewProject, "progress">;
}) {
  return <Progress {...project.progress} empty="Keine Aufgaben" />;
}

const germanDate = (date: string) => date.split("-").reverse().join(".");

export function TargetDate({
  project: { targetDate },
  empty = <Empty />,
}: {
  project: Pick<OverviewProject, "targetDate">;
  empty?: ReactNode;
}) {
  if (!targetDate) return empty;
  return isTargetOverdue(targetDate) ? (
    <span className="text-negative font-medium">
      {germanDate(targetDate)}, überfällig
    </span>
  ) : (
    <span className="tabular-nums">{germanDate(targetDate)}</span>
  );
}

/** Below the name on a phone, such as „2 von 9 erledigt, bis 26. Feb.“. */
export function projectSubline({
  progress,
  targetDate,
}: Pick<OverviewProject, "progress" | "targetDate">) {
  const { done, total } = progress;
  return [
    total === 0 ? "Keine Aufgaben" : `${done} von ${total} erledigt`,
    targetDate && `bis ${shortDate({ date: targetDate })}`,
    isTargetOverdue(targetDate) && "überfällig",
  ]
    .filter(Boolean)
    .join(", ");
}

export function CardFacts({ project }: Pick<Props, "project">) {
  const { targetDate, lead } = project;
  const overdue = isTargetOverdue(targetDate) ? ", überfällig" : "";
  return (
    <>
      <ProjectProgress project={project} />
      <span className="text-muted flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] empty:hidden">
        {targetDate && (
          <span
            className={`inline-flex items-center gap-1 ${overdue && "text-negative font-medium"}`}
          >
            <Icon name="calendar" className="size-3.5" />
            <span className="sr-only">Zieltermin: </span>
            {shortDate({ date: targetDate })}
            {overdue}
          </span>
        )}
        {lead && (
          <span
            data-tip={`Leitung: ${lead.name}`}
            className="ml-auto inline-flex"
          >
            <Avatar name={lead.name} id={lead.id} />
            <span className="sr-only">Leitung: {lead.name}</span>
          </span>
        )}
      </span>
    </>
  );
}

const names = (all: Choice[]) => all.map(({ name }) => name).join(", ");

/** The content of one cell of the table. */
export function ProjectCell({
  column,
  project,
  source,
}: Props & { column: string }) {
  switch (column) {
    case "status":
      return <ProjectStatus project={project} source={source} />;
    case "leitung":
      return project.lead ? <PersonName {...project.lead} /> : <Empty />;
    case "fortschritt":
      return <ProjectProgress project={project} />;
    case "zieltermin":
      return <TargetDate project={project} />;
    case "verantwortlich":
      return project.responsibleGroup?.name ?? <Empty />;
    case "beteiligt":
      return project.members?.length ? (
        <span data-tip={names(project.members)} className="line-clamp-2">
          {names(project.members)}
        </span>
      ) : (
        <Empty />
      );
    case "links":
      return project.webLinks.length > 0 ? (
        <ul className="flex flex-wrap gap-x-3">
          {project.webLinks.map(({ label, url }, at) => (
            <li key={at} className="min-w-0">
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-fg min-h-target inline-flex items-center break-words underline"
              >
                {label}
                <span className="sr-only"> (neues Fenster)</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <Empty />
      );
  }
  const field = fieldOf(source.fields, column);
  const value = field && (project.customFields[field.fieldId] ?? null);
  if (field && hasOptions(field.type) && [value ?? []].flat().length > 0) {
    return (
      <span className="flex flex-wrap gap-1">
        <ChosenChips
          choices={namedChoices(field.options)}
          ids={[value].flat().map(String)}
          none=""
        />
      </span>
    );
  }
  return (
    (field &&
      formatFieldValue(
        field.type,
        project.customFields[field.fieldId] ?? null,
        field.type === "person" ? source.people : namedEntries(field.options),
      )) || <Empty />
  );
}
