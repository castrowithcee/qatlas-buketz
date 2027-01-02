import { useTranslations } from "next-intl";
import { PROJECT_AREAS } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/areas";
import {
  baseAppsPath,
  baseRelationsPath,
  baseRulesPath,
  baseTablesPath,
  baseUsagePath,
  filesPath,
  placeBoardsPath,
  placeChatPath,
  placeHomePath,
  placeSettingsPath,
  workspaceBasesPath,
  workspaceProjectsPath,
  workspaceTeamspacesPath,
} from "@/lib/auth/routes";
import { APP_PAGE, PLACE_CONTENT, PLACE_PAGE, PLACE_TITLE } from "../app-page";
import { Chip } from "../chip";
import { within, type NavWorkspace } from "../nav-entries";
import { PageHeader } from "../page-header";
import { personalText, type PersonalOwner } from "../personal-text";
import { SymbolTile } from "../symbol";
import { TabNav, type TabItem } from "../tab-nav";
import { Bone } from "./bones";
import type { FrameProps } from "./shapes";

type PlaceKind = "project" | "teamspace" | "base" | "personal";
type Place = { path: string; workspaceId: string; kind: PlaceKind; id: string };

export const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const KINDS: Record<string, PlaceKind> = {
  projekte: "project",
  wissen: "teamspace",
  bases: "base",
  persoenlich: "personal",
};
const PLACE = new RegExp(
  `^/workspaces/(${ID})/(${Object.keys(KINDS).join("|")})/(${ID})(?=/|$)`,
  "i",
);

/** The project, teamspace, base or personal area that a page lies in. */
export function placeOf(pathname: string): Place | undefined {
  const [path, workspaceId, area, id] = PLACE.exec(pathname) ?? [];
  return path
    ? { path, workspaceId: workspaceId!, kind: KINDS[area!]!, id: id! }
    : undefined;
}

type Texts = ReturnType<typeof useTranslations<"frame">>;

type KnownPlace = {
  name: string;
  archived?: boolean;
  canManage?: boolean;
  personal?: PersonalOwner;
};

/**
 * What the frame of the app knows of a place. It has all those in use that the account sees, but of the projects in
 * personal areas, of the areas of others and of archived teamspaces and bases no name.
 */
export function knownPlace(
  { workspaceId, kind, id }: Place,
  workspaces: readonly NavWorkspace[],
  personalName: string,
): KnownPlace | undefined {
  const workspace = workspaces.find((one) => one.id === workspaceId);
  if (!workspace) return undefined;
  if (kind === "personal") {
    return workspace.ownPlaces?.includes(id)
      ? { name: personalName }
      : undefined;
  }
  const places: readonly (KnownPlace & { id: string })[] = {
    project: workspace.projects,
    teamspace: workspace.teamspaces,
    base: workspace.bases,
  }[kind];
  return places.find((one) => one.id === id);
}

type Tab = TabItem & {
  /** Only the server knows whether there is one. */
  isUnsure?: boolean;
};

/** As in the layouts of the places. */
function tabsOf(
  t: Texts,
  { workspaceId, kind, id }: Place,
  canManage = false,
): Tab[] {
  if (kind === "project") {
    return PROJECT_AREAS.map(({ title, icon, isChat, path }) => ({
      title,
      icon,
      href: path(workspaceId, id),
      isUnsure: isChat,
    }));
  }
  const files = {
    title: t("nav.files.title"),
    href: filesPath(workspaceId, { kind, id }),
  };
  if (kind === "base") {
    return [
      {
        title: t("loading.tabs.tables"),
        href: baseTablesPath(workspaceId, id),
      },
      {
        title: t("loading.tabs.relations"),
        href: baseRelationsPath(workspaceId, id),
      },
      {
        title: t("loading.tabs.apps"),
        href: baseAppsPath(workspaceId, id),
        isUnsure: !canManage,
      },
      {
        title: t("loading.tabs.rules"),
        href: baseRulesPath(workspaceId, id),
        isUnsure: !canManage,
      },
      files,
      {
        title: t("loading.tabs.usedIn"),
        href: baseUsagePath(workspaceId, id),
        isUnsure: true,
      },
    ];
  }
  const home = placeHomePath(workspaceId, { kind, id });
  if (kind === "personal")
    return [{ title: t("loading.tabs.overview"), href: home }, files];
  const place = { kind, id };
  return [
    { title: t("loading.tabs.pages"), href: home },
    { title: t("nav.boards.title"), href: placeBoardsPath(workspaceId, place) },
    files,
    {
      title: t("nav.chat.title"),
      href: placeChatPath(workspaceId, place),
      isUnsure: true,
    },
    {
      title: t("loading.tabs.settings"),
      href: placeSettingsPath(workspaceId, place),
      icon: "settings",
    },
  ];
}

/** Where the head leads back to, and how a wide screen calls that. */
function wayBack(
  t: Texts,
  { workspaceId, kind }: Place,
  personal?: PersonalOwner,
) {
  const link = (href: string, label: string) => ({
    href,
    label,
    prefetch: false as const,
  });
  switch (kind) {
    case "project":
      return {
        back: link(workspaceProjectsPath(workspaceId), t("nav.projects.title")),
      };
    case "teamspace": {
      const all = link(
        workspaceTeamspacesPath(workspaceId),
        t("nav.knowledge.title"),
      );
      return { back: all, crumb: all };
    }
    case "base": {
      const all = link(
        workspaceBasesPath(workspaceId),
        personal ? personalText(personal) : t("nav.bases.title"),
      );
      return { back: all, crumb: all };
    }
    case "personal":
      return {};
  }
}

/** Head and tabs of a place. */
export function PlaceFrame({
  pathname,
  workspaces,
  children,
  place = placeOf(pathname)!,
  known: given,
}: FrameProps & { place?: Place; known?: KnownPlace }) {
  const t = useTranslations("frame");
  const known = given ?? knownPlace(place, workspaces, t("nav.personal.title"));
  const { kind, id, path, workspaceId } = place;
  // Its own address leads on to a table.
  const current =
    kind === "base" && pathname === path
      ? baseTablesPath(workspaceId, id)
      : pathname;
  return (
    <div className={`${PLACE_PAGE} flex-1`}>
      <div className={PLACE_TITLE}>
        <PageHeader
          title={known?.name ?? ""}
          titleField={known ? undefined : <Bone className="h-5 w-48" />}
          icon={
            kind === "personal" ? undefined : known ? (
              <SymbolTile kind={kind} id={id} name={known.name} />
            ) : (
              <Bone className="size-7" />
            )
          }
          {...wayBack(t, place, known?.personal)}
          menu={
            // The room of its menu, which decides the height of the line.
            <>
              <span className="size-[32px] shrink-0 pointer-coarse:size-[44px]" />
              {known?.archived && <Chip>{t("loading.archived")}</Chip>}
            </>
          }
        />
      </div>
      <TabNav
        label={t("areas")}
        className="px-4 md:px-6"
        current={current}
        prefetch={false}
        items={tabsOf(t, place, known?.canManage).filter(
          ({ isUnsure, href }) => !isUnsure || within(current, href),
        )}
      />
      <div className={`${PLACE_CONTENT} flex-1`}>{children}</div>
    </div>
  );
}

/** The way into the personal area: who has one is led there, all others get a list. */
export function PersonalEntryFrame(props: FrameProps) {
  const personal = useTranslations("frame.nav")("personal.title");
  const { pathname, workspaces, children } = props;
  const [, , workspaceId = ""] = pathname.split("/");
  const hasOwn = workspaces.find(({ id }) => id === workspaceId)?.ownPlaces
    ?.length;
  if (!hasOwn) {
    return (
      <div className={APP_PAGE}>
        <PageHeader title={personal} />
        {children}
      </div>
    );
  }
  const path = placeHomePath(workspaceId, { kind: "personal", id: "" });
  return (
    <PlaceFrame
      {...props}
      pathname={path}
      place={{ path, workspaceId, kind: "personal", id: "" }}
      known={{ name: personal }}
    />
  );
}
