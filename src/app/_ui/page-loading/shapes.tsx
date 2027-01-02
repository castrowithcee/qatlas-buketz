import { useTranslations } from "next-intl";
import type { ComponentType, ReactNode } from "react";
import { ACCOUNT_PATH, ADMIN_PATH } from "@/lib/auth/routes";
import { APP_PAGE, PLACE_CONTENT, PLACE_PAGE } from "../app-page";
import { within, type NavEntry, type NavWorkspace } from "../nav-entries";
import { useSettingsTitle } from "../nav-titles";
import { PageHeader } from "../page-header";
import type { AnyPresentation } from "../presentations";
import {
  currentSetting,
  entriesOf,
  INSTANCE_GROUPS,
  settingsFrame,
} from "../settings-nav";
import {
  Bone,
  ConversationBones,
  FieldBones,
  Line,
  RowBones,
  SettingsBarBones,
  SettingsBones,
  TableBones,
  TileBones,
  TreeBones,
  ViewBarBones,
  viewBones,
} from "./bones";
import { ChatBones } from "./chat-bones";
import { BoardBones, FileBones, FolderBones, PageBones } from "./item-bones";
import { ID, PersonalEntryFrame, PlaceFrame } from "./place-frame";
import { SearchBones } from "./search-bones";
import type { Spot } from "./spot";

type PageProps = {
  pathname: string;
  /** What the sidebar of the account lists. Nothing else may be named before the server has answered. */
  workspaces: readonly NavWorkspace[];
};
export type FrameProps = PageProps & { children: ReactNode };
export type ContentProps = PageProps & {
  presentation?: AnyPresentation;
  params: URLSearchParams;
  /** Where the form appears, for a content beside something that may be shown already. */
  level: Spot["level"];
};

/** The form of a page while it loads. */
export type Shape = {
  /** Around the content, where the page replaces the whole content area. */
  Frame: ComponentType<FrameProps>;
  /** The page lies below the head and the tabs of its place, so these stay when one comes from there. */
  isInPlace?: true;
  /** Above the content. The page has a LoadingSpot of the level `part` below it. */
  Bar?: ComponentType;
  Content: ComponentType<ContentProps>;
  /** A part of it can be used already. Everything else in it is marked with OUT_OF_REACH. */
  isUsable?: true;
  /**
   * Left, the page is kept for the next visit, see kept-pages.ts. Only what shows its content with the answer of the
   * server, what the stream of one workspace tells the loss of, and no settings, which may show secrets.
   */
  isKept?: true;
};

const IDS = new RegExp(`(?<=/)${ID}(?=/|$)`, "gi");

type Title =
  | `nav.${NavEntry["id"]}.title`
  | "list.sharedWithMe"
  | "loading.notificationSettings";

const titled = (
  title: Title,
  /** The page above, which a phone leads back to. */
  above?: Title,
  hasCrumb = true,
) =>
  function TitledFrame({ pathname, children }: FrameProps) {
    const t = useTranslations("frame");
    const back = above
      ? {
          href: pathname.slice(0, pathname.lastIndexOf("/")),
          label: t(above),
          prefetch: false as const,
        }
      : undefined;
    return (
      <div className={APP_PAGE}>
        <PageHeader
          title={t(title)}
          back={back}
          crumb={hasCrumb ? back : undefined}
          // The room of its main action, which decides the height of the line on a phone.
          action={<span className="block max-md:size-[44px]" />}
        />
        {children}
      </div>
    );
  };

/** For a page that brings its own head. */
const PlainFrame = ({ children }: FrameProps) => (
  <div className="flex w-full min-w-0 flex-1 flex-col">{children}</div>
);

const SinglePageFrame = ({ children }: FrameProps) => (
  <div className={`${PLACE_PAGE} flex-1`}>
    <div className={`${PLACE_CONTENT} flex-1`}>{children}</div>
  </div>
);

/** The settings of the account, of a workspace and of the instance. A phone has a strip above all of their pages. */
const SettingsFrame = ({ pathname, children }: FrameProps) => (
  <>
    {within(pathname, ACCOUNT_PATH) ? (
      <div className="border-line border-b md:hidden">
        <div className="h-target" />
        <div className="h-[2.6875rem]" />
      </div>
    ) : (
      <div
        className={`border-line border-b md:hidden ${within(pathname, ADMIN_PATH) ? "h-11" : "bg-ground h-[2.8125rem]"}`}
      />
    )}
    {children}
  </>
);

/** What one goes to has the name that its entry in the navigation has, unless it lies deeper. */
function useTitleOf({ pathname, workspaces }: PageProps) {
  const titleOf = useSettingsTitle();
  const groups = settingsFrame(pathname, [...workspaces])?.groups ?? [
    { entries: INSTANCE_GROUPS.flat() },
  ];
  const entry = currentSetting(entriesOf(groups), pathname);
  return entry && (entry.href === pathname || entry.alsoAt)
    ? titleOf(entry.id)
    : undefined;
}

const settings = (Fields: () => ReactNode): Shape => ({
  Frame: SettingsFrame,
  Content: function SettingsPageBones(page) {
    const title = useTitleOf(page);
    return (
      <div className={APP_PAGE}>
        <PageHeader
          title={title ?? ""}
          titleField={title ? undefined : <Bone className="h-5 w-48" />}
        />
        <Fields />
      </div>
    );
  },
});
const SETTINGS = settings(FieldBones);
const WIDE_SETTINGS = settings(TableBones);

const inPlace = (page: Pick<Shape, "Bar" | "Content">): Shape => ({
  ...page,
  Frame: PlaceFrame,
  isInPlace: true,
});
const kept = (shape: Shape): Shape => ({ ...shape, isKept: true });
const PLACE_SETTINGS = inPlace({
  Bar: SettingsBarBones,
  Content: SettingsBones,
});
const ENTRIES = kept(
  inPlace({ Bar: ViewBarBones, Content: viewBones("table") }),
);
const PLAIN = inPlace({ Content: RowBones });

const filesOf = (place: string): Record<string, Shape> => ({
  [`${place}/dateien`]: kept(inPlace({ Content: TableBones })),
  [`${place}/dateien/*`]: inPlace({ Content: FileBones }),
  [`${place}/dateien/ordner/*`]: kept(inPlace({ Content: FolderBones })),
});
/** What a place for pages and boards has below its address. */
const contentOf = (place: string, pages: string): Record<string, Shape> => ({
  ...filesOf(place),
  [`${place}/boards`]: kept(inPlace({ Content: TileBones })),
  [`${place}/boards/*`]: inPlace({ Content: BoardBones }),
  [`${place}/${pages}/*`]: kept({
    Frame: SinglePageFrame,
    Content: PageBones,
  }),
});

const CHAT: Shape = { Frame: PlainFrame, Content: ChatBones };
const SEARCH: Shape = {
  Frame: PlainFrame,
  Content: SearchBones,
  isUsable: true,
};

/**
 * The form of each page by its address below the workspace, or by the whole one outside of workspaces, with `*` for
 * an id and `**` at the end for every address from there on. An address without an entry leaves the old page in place
 * until the new one is there. An item that opens over a view, such as a task, has none.
 */
const SHAPES: Record<string, Shape> = {
  aufgaben: kept({
    Frame: titled("nav.tasks.title"),
    Bar: ViewBarBones,
    Content: viewBones("list"),
  }),
  suche: SEARCH,
  papierkorb: SEARCH,
  hinweise: {
    Frame: titled("nav.notifications.title"),
    Content: () => (
      <div className="flex flex-col gap-3">
        <Bone className="h-9 w-48 max-md:h-12 max-md:w-full" />
        <RowBones />
      </div>
    ),
  },
  "hinweise/einstellungen": {
    Frame: titled("loading.notificationSettings", "nav.notifications.title"),
    Content: FieldBones,
  },

  projekte: kept({
    Frame: titled("nav.projects.title"),
    Bar: ViewBarBones,
    Content: viewBones("table"),
  }),
  ...contentOf("projekte/*", "dokumentation"),
  "projekte/*": kept(
    inPlace({ Bar: ViewBarBones, Content: viewBones("list") }),
  ),
  "projekte/*/dokumentation": kept(inPlace({ Content: TreeBones })),
  "projekte/*/chat": inPlace({ Content: ConversationBones }),
  "projekte/*/einstellungen/**": PLACE_SETTINGS,

  wissen: kept({
    Frame: titled("nav.knowledge.title"),
    Content: () => (
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-2.5">
          <Bone className="h-4 w-28" />
          <Bone className="h-3.5 w-full max-w-xl" />
          <Line at={1} />
        </div>
        <TableBones />
      </div>
    ),
  }),
  ...contentOf("wissen/*", "seiten"),
  "wissen/*": kept(inPlace({ Content: TreeBones })),
  "wissen/*/chat": inPlace({ Content: ConversationBones }),
  "wissen/*/einstellungen/**": PLACE_SETTINGS,
  geteilt: {
    Frame: titled("list.sharedWithMe", "nav.knowledge.title", false),
    Content: RowBones,
  },
  "geteilt/*": { Frame: SinglePageFrame, Content: PageBones },

  persoenlich: { Frame: PersonalEntryFrame, Content: PersonalBones },
  ...contentOf("persoenlich/*", "seiten"),
  "persoenlich/*": kept(inPlace({ Content: PersonalBones })),
  "persoenlich/*/einstellungen/**": inPlace({ Content: FieldBones }),

  bases: kept({ Frame: titled("nav.bases.title"), Content: TableBones }),
  ...filesOf("bases/*"),
  // Leads on to the first table, whose address is not that of the place.
  "bases/*": ENTRIES,
  "bases/*/tabellen": ENTRIES,
  "bases/*/tabellen/*": ENTRIES,
  "bases/*/tabellen/*/felder": inPlace({ Content: TableBones }),
  "bases/*/beziehungen": inPlace({ Content: TileBones }),
  "bases/*/apps": PLAIN,
  "bases/*/regeln": PLAIN,
  "bases/*/verwendung": PLAIN,
  "bases/*/einstellungen/**": PLACE_SETTINGS,

  boards: kept({
    Frame: titled("nav.boards.title"),
    Content: ({ presentation }) => (
      <div className="flex min-w-0 flex-col gap-3">
        <Bone className="h-target w-44" />
        {presentation === "table" ? <TableBones /> : <TileBones />}
      </div>
    ),
  }),
  "boards/*": { Frame: PlainFrame, Content: BoardBones },

  dateien: kept({ Frame: titled("nav.files.title"), Content: TableBones }),
  "dateien/*": { Frame: PlainFrame, Content: FileBones },
  "dateien/ordner/*": kept({ Frame: PlainFrame, Content: FolderBones }),

  chat: CHAT,
  "chat/*": CHAT,
  "chat/mit/*": CHAT,
  "chat/threads": CHAT,
  "chat/durchsuchen": CHAT,

  "konto/**": SETTINGS,
  "admin/**": SETTINGS,
  "admin/konten": WIDE_SETTINGS,
  "admin/protokoll": WIDE_SETTINGS,
  "admin/uebersicht": WIDE_SETTINGS,
  "einstellungen/**": SETTINGS,
  "einstellungen/uebersicht": WIDE_SETTINGS,
  mitglieder: WIDE_SETTINGS,
  zugriffe: WIDE_SETTINGS,
  protokoll: WIDE_SETTINGS,
  "gruppen/**": SETTINGS,
  "rollen/**": SETTINGS,
  felder: SETTINGS,
  "kataloge/**": SETTINGS,
  "persoenliche-bereiche/**": SETTINGS,
};

/** Pages first, and below them what else lies in the area. */
function PersonalBones() {
  return (
    <>
      <Bone className="my-0.5 h-4 w-72 max-w-full" />
      <Bone className="mt-2 h-4 w-16" />
      <TreeBones />
    </>
  );
}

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
