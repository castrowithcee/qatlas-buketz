import type { Metadata } from "next";
import { ArchiveSetting } from "@/app/_ui/archive-setting";
import { DeleteSetting } from "@/app/_ui/delete-place";
import { PlaceChatSetting } from "@/app/_ui/chat/place-chat-setting";
import { linksText } from "@/app/_ui/link-text";
import {
  LinksSetting,
  SelectSetting,
  SettingRow,
  SwitchSetting,
  TextSetting,
} from "@/app/_ui/setting";
import { SymbolSetting } from "@/app/_ui/symbol-button";
import { getWorkspaceCatalogs, LISTED_CATALOGS } from "@/lib/catalogs";
import { getListChoices } from "@/lib/catalogs/lists";
import { getPeople } from "@/lib/people";
import {
  PROJECT_CODE_MAX_LENGTH,
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
} from "@/lib/projects";
import { getPlaceChat } from "@/lib/chat";
import { targetsInTexts } from "@/lib/pages/content-titles";
import { readProjectTargetTitles } from "@/lib/tasks";
import { SafeMarkdown } from "../aufgaben/markdown";
import { entriesOfList } from "../aufgaben/task-lists";
import { requireProject } from "../project";
import { DescriptionSetting } from "./description-setting";
import { HISTORY_ACCESS_NAMES } from "./history-access-names";
import { ListSetting } from "./lists-setting";
import { SHARING_NAMES } from "./sharing-names";

export const metadata: Metadata = { title: "Einstellungen – Qatlas One" };

const heading = "text-[0.9375rem] font-semibold";

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  const written = targetsInTexts([project.description]).filter(
    ({ kind }) => kind === "short_id",
  );
  const shortIds =
    written.length > 0
      ? await readProjectTargetTitles(actor, projectId, written)
      : [];
  const progress = (
    <SettingRow label="Fortschritt">
      {project.progress.done} von {project.progress.total} Aufgaben erledigt
    </SettingRow>
  );
  // Only who manages the project is told who may share.
  if (project.sharing === null || project.historyAccess === null) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Allgemein</h2>
        <p className="text-muted text-sm">
          Ändern kann nur, wer das Projekt verwaltet.
        </p>
        <SettingRow label="Name">{project.name}</SettingRow>
        <SettingRow label="Beschreibung">
          {project.description ? (
            <SafeMarkdown shortIds={shortIds}>
              {project.description}
            </SafeMarkdown>
          ) : (
            "Keine"
          )}
        </SettingRow>
        {progress}
      </section>
    );
  }
  const [workspace, leads, chat, choices] = await Promise.all([
    getWorkspaceCatalogs(actor, id),
    getPeople(actor, id, project.leadId ? [project.leadId] : []),
    getPlaceChat(actor, { kind: "project", id: projectId }),
    getListChoices(actor, projectId),
  ]);
  const place = {
    accountId: actor.accountId,
    place: { kind: "project" as const, id: projectId },
    version: project.version,
  };
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Allgemein</h2>
        <TextSetting
          {...place}
          setting="name"
          label="Name"
          value={project.name}
          required
          maxLength={PROJECT_NAME_MAX_LENGTH}
        />
        <DescriptionSetting
          shortIds={shortIds}
          {...place}
          value={project.description}
          maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
        />
        <SelectSetting
          {...place}
          setting="statusId"
          label="Status"
          value={project.statusId ?? ""}
          options={(workspace?.catalogs["project-statuses"] ?? [])
            .filter((entry) => entry.active || entry.id === project.statusId)
            .map((entry) => ({
              id: entry.id,
              name: entry.active ? entry.name : `${entry.name} (deaktiviert)`,
            }))}
          empty="Keiner"
        />
        <SelectSetting
          {...place}
          setting="leadId"
          label="Leitung"
          value={project.leadId ?? ""}
          people={{ scope: { kind: "project_lead", projectId }, known: leads }}
          empty="Keine"
          hint="Die Leitung ist Ansprechperson. Rechte bekommt sie dadurch nicht."
        />
        <TextSetting
          {...place}
          setting="startDate"
          label="Beginn"
          type="date"
          value={project.startDate ?? ""}
          to={project.targetDate ?? undefined}
        />
        <TextSetting
          {...place}
          setting="targetDate"
          label="Zieltermin"
          type="date"
          value={project.targetDate ?? ""}
          from={project.startDate ?? undefined}
        />
        <SettingRow label="Symbol und Farbe">
          <SymbolSetting kind="project" id={projectId} name={project.name} />
        </SettingRow>
        {progress}
      </section>
      {workspace && choices && (
        <section className="flex flex-col gap-3">
          <h2 className={heading}>Status und Typen der Aufgaben</h2>
          {LISTED_CATALOGS.map((catalog) => {
            const { used, lists } = choices[catalog];
            const isOwn = lists.some(({ id, isOwn }) => id === used && isOwn);
            const canManageWorkspace = workspace.denied === null;
            const at = { id: projectId, name: project.name };
            return (
              <ListSetting
                key={catalog}
                workspaceId={id}
                project={at}
                choices={lists}
                canManageWorkspace={canManageWorkspace}
                list={{
                  ...{ catalog, id: used, isOwn, project: at },
                  all: !isOwn && canManageWorkspace,
                  entries: entriesOfList(workspace.catalogs[catalog], used),
                }}
              />
            );
          })}
          <p className="text-muted text-[0.8125rem]">
            Ein Projekt nutzt eine Liste des Workspace oder führt eine eigene.
            Vor einem Wechsel siehst du, was aus den Aufgaben wird.
          </p>
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h2 className={heading}>Nummern der Aufgaben</h2>
        <TextSetting
          {...place}
          setting="code"
          label="Kürzel"
          value={project.code}
          required
          maxLength={PROJECT_CODE_MAX_LENGTH}
          capitals
        />
        <SwitchSetting
          {...place}
          setting="hidesShortIds"
          label="Nummern zeigen"
          value={String(project.hidesShortIds)}
          inverted
        />
        <p className="text-muted text-[0.8125rem]">
          Jede Aufgabe behält ihre Nummer, auch in einem anderen Projekt. Ein
          altes Kürzel führt weiter zum Ziel.
        </p>
      </section>
      <section className="flex flex-col gap-2.5">
        <h2 className={heading}>Links</h2>
        <LinksSetting {...place} value={linksText(project.webLinks)} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className={heading}>Teilen und Verlauf</h2>
        <SelectSetting
          {...place}
          setting="sharing"
          label="Aufgaben teilen"
          value={project.sharing}
          options={[
            { id: "editors", name: SHARING_NAMES.editors },
            { id: "managers", name: SHARING_NAMES.managers },
          ]}
          hint="Wer Aufgaben auch anderen Projekten zuordnen darf."
        />
        <SelectSetting
          {...place}
          setting="historyAccess"
          label="Verlauf sehen"
          value={project.historyAccess}
          options={[
            { id: "editors", name: HISTORY_ACCESS_NAMES.editors },
            { id: "managers", name: HISTORY_ACCESS_NAMES.managers },
          ]}
          hint="Bei „Nur Verwalter“ sehen alle anderen von den Änderungen an Aufgaben und Seiten nur das Datum der letzten Änderung."
          question={{
            unless: "editors",
            title: "Verlauf einschränken",
            text: "Wer das Projekt nicht verwaltet, sieht den Verlauf und frühere Fassungen dann nicht mehr, nur noch das Datum der letzten Änderung.",
            confirm: "Einschränken",
          }}
        />
      </section>
      {chat?.canSwitch && (
        <PlaceChatSetting
          workspaceId={id}
          place={place.place}
          archived={project.archived}
          on={chat.channel !== null}
          wasOn={chat.switchedOff !== null}
        />
      )}
      <section className="flex flex-col gap-2.5">
        <h2 className={heading}>Projekt abschließen</h2>
        <ArchiveSetting
          place={place.place}
          name={project.name}
          version={project.version}
          archived={project.archived}
        />
        <DeleteSetting
          place={place.place}
          name={project.name}
          version={project.version}
          archived={project.archived}
        />
      </section>
    </>
  );
}
