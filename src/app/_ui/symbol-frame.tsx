"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { ShownSymbols } from "@/lib/symbols/rules";
import { ConfirmSheet } from "./confirm-sheet";
import { followChanges } from "./follow-changes";
import { reloadPlace } from "./page-tree-store";
import { SymbolsProvider } from "./symbol";
import { readSymbolAction, saveSymbolAction } from "./symbol-actions";
import { SymbolWindow, type SymbolSubject } from "./symbol-window";
import { useLazyComponent } from "./use-lazy-component";

export const SYMBOLS_PATH = "/api/symbols";

// Handed over from here: what only a part loaded later names, no page would bring along.
const ACTIONS = { read: readSymbolAction, save: saveSymbolAction };
const loadSheet = () =>
  import("./symbol-sheet").then(({ SymbolSheet }) => SymbolSheet);

/** What the layout has read, or what was read after a change of others since then. */
function useSymbols(read: ShownSymbols, workspaceId: string | undefined) {
  const [shown, setShown] = useState({ read, symbols: read });
  if (shown.read !== read) setShown({ read, symbols: read });
  useEffect(() => {
    if (!workspaceId) return;
    let isGone = false;
    const following = followChanges({
      workspaceId,
      // The color of a project is part of it.
      concerns: ({ type }) => type === "symbol" || type === "project",
      // Not a refresh of the page: that is up to the page, which may show nothing of it.
      refresh: () =>
        void fetch(SYMBOLS_PATH)
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null)
          .then((symbols: ShownSymbols | null) => {
            if (isGone) return;
            if (symbols) setShown((now) => ({ ...now, symbols }));
            following.refreshed();
          }),
      onConnection: () => {},
    });
    return () => {
      isGone = true;
      following.stop();
    };
  }, [workspaceId]);
  return shown.symbols;
}

/** Around everything of the app: the symbols of all places, and the window that changes one. */
export function SymbolFrame({
  symbols,
  workspaceId,
  children,
}: {
  symbols: ShownSymbols;
  /** The chosen one, whose changes are followed. */
  workspaceId: string | undefined;
  children: ReactNode;
}) {
  const shown = useSymbols(symbols, workspaceId);
  const [subject, setSubject] = useState<SymbolSubject | null>(null);
  const { Component: Window, hasFailed } = useLazyComponent(
    subject !== null,
    loadSheet,
  );
  const close = () => setSubject(null);
  return (
    <SymbolsProvider value={shown}>
      <SymbolWindow value={setSubject}>
        {children}
        {subject && hasFailed && (
          <ConfirmSheet
            title="Symbol ändern"
            confirm="Seite neu laden"
            onClose={close}
            onConfirm={() => window.location.reload()}
          >
            Das Fenster konnte nicht geladen werden. Prüfe die Verbindung und
            lade die Seite neu.
          </ConfirmSheet>
        )}
        {subject && Window && (
          <Window
            key={subject.id}
            subject={subject}
            actions={ACTIONS}
            onSaved={() => subject.placeId && reloadPlace(subject.placeId)}
            onClose={close}
          />
        )}
      </SymbolWindow>
    </SymbolsProvider>
  );
}
