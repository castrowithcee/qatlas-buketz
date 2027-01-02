import { useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef } from "react";
import { TRASH_PATH } from "@/lib/auth/routes";
import { PageHeader } from "../page-header";
import { SEARCH_HEAD, SearchBox, searchLabel } from "../search/search-box";
import { leaveTyped } from "../search/typed-ahead";
import { Bone, OUT_OF_REACH, RowBones, times } from "./bones";
import type { ContentProps } from "./shapes";

/** The search and the trash. Their field can be written in already. The page takes over what it holds. */
export function SearchBones({ pathname, params }: ContentProps) {
  const t = useTranslations("frame.nav");
  const isTrash = pathname === TRASH_PATH;
  const text = params.get("q") ?? "";
  const field = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const input = field.current!;
    return () => leaveTyped(pathname, input);
  }, [pathname]);
  // As the page does. Not before the former focus is noted, which a given up navigation brings back.
  useEffect(() => {
    if (!text && window.matchMedia("(pointer: fine)").matches) {
      field.current!.focus({ preventScroll: true });
    }
  }, [text]);

  return (
    <>
      <div className={SEARCH_HEAD}>
        {isTrash && (
          <div {...OUT_OF_REACH}>
            <PageHeader title={t("trash.title")} />
          </div>
        )}
        <SearchBox
          ref={field}
          path={pathname}
          label={searchLabel(isTrash)}
          defaultValue={text}
        />
        <div {...OUT_OF_REACH} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-5 overflow-hidden py-1">
            <span className="h-target" />
            {times(7, (at) => (
              <Bone key={at} className="h-4 w-16 shrink-0" />
            ))}
          </div>
          <div className="flex items-center gap-1.5 overflow-hidden max-md:py-1">
            {times(5, (at) => (
              <Bone key={at} className="h-target w-24 shrink-0" />
            ))}
          </div>
        </div>
      </div>
      <div {...OUT_OF_REACH} className="p-2 md:px-4">
        <RowBones />
      </div>
    </>
  );
}
