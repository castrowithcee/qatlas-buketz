import type { ComponentType, ReactNode } from "react";
import { PROJECT_AREAS } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/areas";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { APP_PAGE, PLACE_CONTENT, PLACE_PAGE, PLACE_TITLE } from "../app-page";
import { Chip } from "../chip";
import { within, type NavWorkspace } from "../nav-entries";
import { PageHeader } from "../page-header";
import type { AnyPresentation } from "../presentations";
import { SymbolTile } from "../symbol";
import { TabNav } from "../tab-nav";
import {
  Bone,
  ConversationBones,
  SettingsBarBones,
  SettingsBones,
  TableBones,
  TileBones,
  TreeBones,
  ViewBarBones,
  viewBones,
} from "./bones";

type FrameProps = {
  pathname: string;
  /** What the sidebar of the account lists. Nothing else may be named before the server has answered. */
  workspaces: readonly NavWorkspace[];
  children: ReactNode;
};

/** The form of a page while it loads. */
export type Shape = {
  /** Around the content, where the page replaces the whole content area. */
  Frame: ComponentType<FrameProps>;
  /** The page lies below the head and the tabs of its place, so these stay when one comes from there. */
  isInPlace?: true;
  /** Above the content. The page has a LoadingSpot of the level `part` below it. */
  Bar?: ComponentType;
  Content: ComponentType<{ presentation?: AnyPresentation }>;
};

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const IDS = new RegExp(`(?<=/)${ID}(?=/|$)`, "gi");
const PLACE = new RegExp(
  `^/workspaces/(${ID})/(projekte|wissen|bases|persoenlich)/(${ID})(?=/|$)`,
  "i",
);

/** The project, teamspace, base or personal area that a page lies in. */
export function placeOf(pathname: string) {
  const [path, workspaceId, , id] = PLACE.exec(pathname) ?? [];
  return path ? { path, workspaceId: workspaceId!, id: id! } : undefined;
}

const titled = (title: string) =>
  function TitledFrame({ children }: FrameProps) {
    return (
      <div className={APP_PAGE}>
        <PageHeader title={title} />
        {children}
      </div>
    );
  };

function ProjectFrame({ pathname, workspaces, children }: FrameProps) {
  const { workspaceId, id } = placeOf(pathname)!;
  const project = workspaces
    .find((one) => one.id === workspaceId)
    ?.projects.find((one) => one.id === id);
  return (
    <div className={`${PLACE_PAGE} flex-1`}>
      <div className={PLACE_TITLE}>
        <PageHeader
          title={project?.name ?? ""}
          titleField={project ? undefined : <Bone className="h-5 w-48" />}
          icon={
            project ? (
              <SymbolTile kind="project" id={id} name={project.name} />
            ) : (
              <Bone className="size-7" />
            )
          }
          back={{
            href: workspaceProjectsPath(workspaceId),
            label: "Zurück zu den Projekten",
            prefetch: false,
          }}
          menu={
            // The room of its menu, which decides the height of the line.
            <>
              <span className="size-[32px] shrink-0 pointer-coarse:size-[44px]" />
              {project?.archived && <Chip>Archiviert</Chip>}
            </>
          }
        />
      </div>
      <TabNav
        label="Projektbereiche"
        className="px-4 md:px-6"
        current={pathname}
        prefetch={false}
        items={PROJECT_AREAS.map((area) => ({
          ...area,
          href: area.path(workspaceId, id),
        })).filter(
          // Whether there is a chat, only the server knows.
          ({ isChat, href }) => !isChat || within(pathname, href),
        )}
      />
      <div className={`${PLACE_CONTENT} flex-1`}>{children}</div>
    </div>
  );
}

const inProject = (page: Pick<Shape, "Bar" | "Content">): Shape => ({
  ...page,
  Frame: ProjectFrame,
  isInPlace: true,
});

/**
 * The form of each page by its address below the workspace, or by the whole one outside of workspaces, with `*` for
 * an id and `**` at the end for every address from there on. An address without an entry leaves the old page in place
 * until the new one is there. An item that opens over a view, such as a task, has none.
 */
const SHAPES: Record<string, Shape> = {
  aufgaben: {
    Frame: titled("Meine Aufgaben"),
    Bar: ViewBarBones,
    Content: viewBones("list"),
  },
  projekte: {
    Frame: titled("Projekte"),
    Bar: ViewBarBones,
    Content: viewBones("table"),
  },
  "projekte/*": inProject({ Bar: ViewBarBones, Content: viewBones("list") }),
  "projekte/*/dokumentation": inProject({ Content: TreeBones }),
  "projekte/*/boards": inProject({ Content: TileBones }),
  "projekte/*/dateien": inProject({ Content: TableBones }),
  "projekte/*/chat": inProject({ Content: ConversationBones }),
  "projekte/*/einstellungen/**": inProject({
    Bar: SettingsBarBones,
    Content: SettingsBones,
  }),
};

export function shapeOf(pathname: string): Shape | undefined {
  const route = pathname
    .replace(IDS, "*")
    .replace(/^\/(workspaces\/\*\/)?/, "");
  if (Object.hasOwn(SHAPES, route)) return SHAPES[route];
  const parts = route.split("/");
  for (let end = parts.length; end > 0; end--) {
    const key = `${parts.slice(0, end).join("/")}/**`;
    if (Object.hasOwn(SHAPES, key)) return SHAPES[key];
  }
}
