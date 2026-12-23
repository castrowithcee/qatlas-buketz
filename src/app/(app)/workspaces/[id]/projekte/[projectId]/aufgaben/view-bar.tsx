import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/app/_ui/button";
import { FilterLinks } from "@/app/_ui/filter";
import {
  activeFilters,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";
import { ViewButton } from "./view-sheet";

/** What stands above the tasks of every view: the display options and the active filters. */
export function ViewBar({
  path,
  source,
  options,
  reset,
  empty,
  children,
}: {
  /** Address of the view without query. */
  path: string;
  source: ViewSource;
  options: ViewOptions;
  /** The default display of the view. */
  reset: ViewOptions;
  /** Whether there is no task to show. */
  empty: boolean;
  /** Further controls of the view. */
  children?: ReactNode;
}) {
  // Resetting the display neither closes the saved view nor changes the presentation.
  const home = {
    ...reset,
    presentation: options.presentation,
    view: options.view,
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <ViewButton
          path={path}
          source={source}
          options={options}
          reset={home}
        />
        {viewQuery(options) !== viewQuery(home) && (
          <Link
            href={path + viewQuery(home)}
            scroll={false}
            className={buttonClass("quiet")}
          >
            Zurücksetzen
          </Link>
        )}
        {children}
      </div>
      <FilterLinks
        items={activeFilters(options, source).map(
          ({ key, value, name, query }) => ({
            key: `${key}:${value}`,
            name,
            href: path + query,
          }),
        )}
      />
      {empty && (
        <p className="text-muted text-sm">
          {Object.keys(options.filters).length > 0
            ? "Keine passenden Aufgaben."
            : "Keine Aufgaben."}
        </p>
      )}
    </>
  );
}
