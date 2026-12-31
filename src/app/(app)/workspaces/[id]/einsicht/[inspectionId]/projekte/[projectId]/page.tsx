import type { Metadata } from "next";
import { Chip } from "@/app/_ui/chip";
import { formatFieldValue } from "@/app/_ui/field-value";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import {
  getInspectedProject,
  listInspectedFiles,
  listInspectedTasks,
} from "@/lib/inspection";
import { SafeMarkdown } from "../../../../projekte/[projectId]/aufgaben/markdown";
import { shortDate } from "../../../../projekte/[projectId]/aufgaben/values";
import { requireInspection } from "../../inspection";
import { FileBrowser, NamedList, PageTree, TaskList } from "../../lists";
import {
  filePart,
  FILES_PER_PART,
  taskPart,
  TASKS_PER_PART,
} from "../../parts";
import { Facts, NotShown, ObjectPage, Section } from "../../view";

export const metadata: Metadata = { title: "Projekt – Qatlas One" };

export default async function InspectedProjectPage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; projectId: string }>;
}) {
  const { id, inspectionId, projectId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  // One after the other: at the same time each would write an entry of its own.
  const found =
    inspection && (await getInspectedProject(actor, inspectionId, projectId));
  const tasks =
    found &&
    (await listInspectedTasks(actor, inspectionId, projectId, {
      limit: TASKS_PER_PART,
      after: null,
    }));
  const files =
    tasks &&
    (await listInspectedFiles(
      actor,
      inspectionId,
      { kind: "project", id: projectId },
      { limit: FILES_PER_PART, after: null },
    ));
  if (!files) return <NotShown inspection={inspection} {...at} />;
  const { project, fields, people, pages, boards } = found;
  const statuses = (await getWorkspaceCatalogs(actor, id))?.catalogs[
    "project-statuses"
  ];
  const day = (date: string | null) => date && shortDate({ date });

  return (
    <ObjectPage
      {...at}
      title={project.name}
      menu={project.archived && <Chip>Archiviert</Chip>}
    >
      <Facts
        items={[
          ["Stand", statuses?.find((one) => one.id === project.statusId)?.name],
          ["Leitung", project.lead?.name],
          ["Beginn", day(project.startDate)],
          ["Zieltermin", day(project.targetDate)],
          ...fields.map(
            ({ fieldId, name, type, options }): [string, string | null] => [
              name,
              formatFieldValue(
                type,
                project.customFields[fieldId] ?? null,
                type === "person" ? people : options,
              ),
            ],
          ),
          ...project.webLinks.map(
            ({ label, url }): [string, React.ReactNode] => [
              label,
              <a
                key={url}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {url}
              </a>,
            ],
          ),
        ]}
      />
      {project.description && (
        <SafeMarkdown>{project.description}</SafeMarkdown>
      )}
      <Section title="Aufgaben" isWide>
        <TaskList projectId={projectId} first={taskPart(tasks, at)} />
      </Section>
      <Section title="Dokumentation" isWide>
        <PageTree pages={pages} />
      </Section>
      {boards.length > 0 && (
        <Section title="Boards" isWide>
          <NamedList kind="board" items={boards} label="Boards" />
        </Section>
      )}
      <Section title="Dateien" isWide>
        <FileBrowser
          place={{ kind: "project", id: projectId }}
          first={filePart(files)}
        />
      </Section>
    </ObjectPage>
  );
}
