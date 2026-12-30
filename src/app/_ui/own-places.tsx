"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { NavWorkspace } from "./nav-entries";

type OwnPlaces = {
  /** The own personal areas and the projects and bases in them. */
  own: ReadonlySet<string>;
  /** Projects and bases in personal areas, also of others. */
  personal: ReadonlySet<string>;
  /** The workspaces whose templates the account sees. */
  templates: ReadonlySet<string>;
};

const Context = createContext<OwnPlaces>({
  own: new Set(),
  personal: new Set(),
  templates: new Set(),
});

export function OwnPlacesProvider({
  workspaces,
  children,
}: {
  workspaces: NavWorkspace[];
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({
      own: new Set(workspaces.flatMap(({ ownPlaces }) => ownPlaces ?? [])),
      personal: new Set(
        workspaces.flatMap(({ personalPlaces }) => personalPlaces ?? []),
      ),
      templates: new Set(
        workspaces.flatMap(({ id, seesTemplates }) =>
          seesTemplates ? [id] : [],
        ),
      ),
    }),
    [workspaces],
  );
  return <Context value={value}>{children}</Context>;
}

export const useOwnPlaces = () => useContext(Context);
