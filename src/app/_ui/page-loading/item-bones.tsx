import { useTranslations } from "next-intl";
import { placePagesPath, sharedPagesPath } from "@/lib/auth/routes";
import { PAGE_BODY } from "../app-page";
import { PAGE_TREE_CLOSED_COOKIE } from "../device-prefs";
import { PagePath } from "../page-path";
import { Sign } from "../symbol";
import { Bone, Line, TableBones, times } from "./bones";
import { knownPlace, placeOf } from "./place-frame";
import type { ContentProps } from "./shapes";

// The forms of single objects that bring a line of their own with the way to them.

/** The room of a button, which decides the height of the line. */
const Room = ({ className = "" }: { className?: string }) => (
  <span className={`size-target shrink-0 ${className}`} />
);

const ItemHead = ({ className }: { className: string }) => (
  <div
    className={`border-rule flex min-h-12 shrink-0 items-center gap-1.5 border-b px-1 py-1 ${className}`}
  >
    <span className="size-[44px] shrink-0 md:hidden" />
    <Bone className="h-3.5 w-16 max-md:hidden" />
    <Bone className="h-4 w-44" />
    <Room />
  </div>
);

/** A page of a place, or one that is shared on its own. */
export function PageBones({ pathname, workspaces }: ContentProps) {
  const t = useTranslations("frame");
  const place = placeOf(pathname);
  const isPersonalOrProject =
    place?.kind === "project" || place?.kind === "personal";
  const hasTree =
    isPersonalOrProject &&
    !document.cookie.includes(`${PAGE_TREE_CLOSED_COOKIE}=1`);
  const known = place && knownPlace(place, workspaces, t("nav.personal.title"));
  const home =
    place && place.kind !== "base"
      ? known && {
          href: placePagesPath(place.workspaceId, {
            kind: place.kind,
            id: place.id,
          }),
          name: known.name,
          sign: <Sign kind={place.kind} id={place.id} />,
        }
      : { href: sharedPagesPath(""), name: t("list.sharedWithMe") };
  const title = <Bone className="h-4 w-32" />;
  return (
    <div
      data-flush
      className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr]"
    >
      <div className="@container col-span-full row-start-1">
        <div
          className={`flex min-h-12 items-center gap-1.5 py-1 md:px-4 ${place ? "max-md:gap-x-0" : "px-1"}`}
        >
          <span className="size-[44px] shrink-0 md:hidden" />
          {place && <Room className={isPersonalOrProject ? "" : "md:hidden"} />}
          <div className="min-w-16 flex-1 max-md:ml-1.5">
            {home ? (
              <PagePath
                steps={[{ ...home, prefetch: false }]}
                current={title}
              />
            ) : (
              title
            )}
          </div>
          <Room />
        </div>
      </div>
      {hasTree && (
        // Left empty: where the tree is there already, it stays and can be seen through this.
        <div className="border-line col-start-1 row-start-2 w-[15.75rem] max-w-[40vw] border-r max-md:hidden" />
      )}
      <div className={PAGE_BODY}>
        <Bone className="my-1 h-7 w-3/5 md:my-1.5 md:h-8" />
        <Bone className="h-4 w-40" />
        <div className="flex flex-col gap-3 pt-3">
          {times(8, (at) => (
            <Line key={at} at={at * 2} className="h-4" />
          ))}
        </div>
      </div>
    </div>
  );
}

export const BoardBones = () => (
  <div data-flush data-wide className="flex min-h-0 flex-1 flex-col">
    <ItemHead className="md:px-4" />
  </div>
);

export const FolderBones = () => (
  <div data-flush className="flex min-w-0 flex-col">
    <ItemHead className="md:px-6" />
    <div className="p-4 pt-2 md:px-6">
      <TableBones />
    </div>
  </div>
);

export const FileBones = () => (
  <div data-flush className="flex min-w-0 flex-col">
    <ItemHead className="md:px-6" />
    <div className="@container p-4 md:px-6">
      <div className="grid gap-7 @min-[52rem]:grid-cols-[minmax(0,1fr)_21rem]">
        <Bone className="h-80 w-full" />
        <div className="flex flex-col gap-3">
          {times(5, (at) => (
            <Line key={at} at={at} />
          ))}
        </div>
      </div>
    </div>
  </div>
);
