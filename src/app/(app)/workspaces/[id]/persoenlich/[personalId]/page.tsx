import type { Metadata } from "next";
import Link from "next/link";
import { BoardsSection } from "@/app/_ui/boards/place-boards";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { PlacePages } from "@/app/_ui/place-pages";
import { Disclosure } from "@/app/_ui/section";
import { encodeCursor } from "@/lib/api/query";
import { listFilesPage } from "@/lib/files";
import { personalPath } from "@/lib/auth/routes";
import { listPersonal } from "@/lib/personal";
import { ownProjects } from "../../../../own-workspaces";
import { SharedAreas } from "../shared-areas";
import { PersonalProjects } from "./personal-projects";
import { requirePersonal } from "./personal";
import { PersonalFiles, type ListedFile } from "./personal-files";

export const metadata: Metadata = { title: "Persönlicher Bereich – Buketz" };

const FILES_PER_PART = 50;

export default async function PersonalOverviewPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  const [files, found, projects] = await Promise.all([
    listFilesPage(
      actor,
      { kind: "personal", id: personalId },
      {
        limit: FILES_PER_PART,
        after: null,
        fields: ["id", "name", "scanStatus"],
      },
    ),
    personal.own ? listPersonal(actor, id) : null,
    personal.own ? ownProjects(id) : null,
  ]);
  const owner = personal.owner?.name ?? "Gelöschtes Konto";
  const items = (files?.items ?? []) as ListedFile[];

  return (
    <>
      <div className="text-muted flex flex-col gap-1 text-sm">
        <p>
          {personal.own
            ? "Diesen Bereich siehst nur du und wen du einlädst."
            : `${owner} hat dich eingeladen.`}
        </p>
        <Disclosure summary="Was gilt hier?" summaryClass="flex w-fit">
          <p>
            {personal.own
              ? "Owner und Admins des Workspace sehen hier weder Inhalte noch Titel. Einladungen kannst du jederzeit zurücknehmen."
              : `Diesen Bereich sehen nur ${owner} und eingeladene Personen. Owner und Admins des Workspace sehen ihn ohne Einladung nicht.`}
          </p>
        </Disclosure>
        {personal.ownerLost && (
          <p className="text-fg">
            {personal.own
              ? "Dieser Bereich ist nur lesbar, weil du in diesem Workspace keinen eigenen Bereich haben darfst."
              : `Dieser Bereich ist nur lesbar, weil ${owner} in diesem Workspace keinen eigenen Bereich haben darf.`}
          </p>
        )}
      </div>
      <PlacePages
        actor={actor}
        workspaceId={id}
        place={{ kind: "personal", id: personalId, name: personal.name }}
        title="Seiten"
        showTitle
        empty={{
          title: "Noch keine Seiten",
          hint: personal.own
            ? "Hier liegen deine eigenen Notizen und Entwürfe."
            : `Hier liegen die Seiten von ${owner}.`,
        }}
      />
      {projects && (projects.canCreate || projects.own.length > 0) && (
        <PersonalProjects
          workspaceId={id}
          projects={projects.own}
          canCreate={projects.canCreate}
        />
      )}
      <BoardsSection
        actor={actor}
        workspaceId={id}
        place={{ kind: "personal", id: personalId }}
      />
      <section data-wide className="flex flex-col gap-1">
        <h2 className="text-sm font-[650]">Dateien</h2>
        <PersonalFiles
          // Another first part starts anew.
          key={items.map((file) => file.id).join()}
          workspaceId={id}
          personalId={personalId}
          first={items}
          next={files?.next ? encodeCursor(files.next) : null}
        />
      </section>
      {found && (
        <SharedAreas
          workspaceId={id}
          areas={found.areas}
          projects={projects?.shared ?? []}
        />
      )}
      {personal.own && (
        <p className="md:hidden">
          <Link
            href={`${personalPath(id, personalId)}/export`}
            className={buttonClass()}
          >
            <Icon name="download" />
            Exportieren
          </Link>
        </p>
      )}
    </>
  );
}
