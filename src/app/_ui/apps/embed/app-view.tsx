"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  fetchEmbeddedApp,
  type EmbeddedApp,
} from "@/app/(base-app)/workspaces/[id]/apps/[appId]/einbettung/request";
import type { OpenAppPage } from "@/lib/apps";
import { appAddressPath } from "@/lib/auth/routes";
import { knownSymbol } from "@/lib/symbols/library";
import { buttonClass } from "../../button";
import { EmptyState } from "../../empty-state";
import { Menu } from "../../menu";
import { LibraryIcon } from "../../symbol";
import { apiAppData } from "../api-data";
import { AppPages } from "../app-bar";
import { LoadFailed } from "../frame";
import { AppPageBlocks } from "../page";
import { useRound } from "../round";
import { EmbeddedAppFrame } from "./app-frame";

/**
 * An app in a block of a page, with the parts that it has at its own address and the access of whoever reads. Which
 * page and which entry is open here is only known here.
 */
export function EmbeddedAppView({
  workspaceId,
  appId,
  startId,
  name,
  setStart,
  isPageLocked = false,
  round,
  onHidden,
}: {
  workspaceId: string;
  appId: string;
  /** Can be one that the account does not get, which nobody is told. */
  startId?: string;
  /** Until more is known. */
  name: string;
  /** Another page of the app comes first from now on. Missing where the page is only read. */
  setStart?: (pageId: string) => void;
  isPageLocked?: boolean;
  /** Counts the changes after which the app is asked for anew. */
  round: number;
  /** The account may not open it, or not any more. */
  onHidden: () => void;
}) {
  const [found, setFound] = useState<EmbeddedApp | null>(null);
  const [problem, setProblem] = useState<"hidden" | "failed" | null>(null);
  const loading = useRef<AbortController>(null);
  const load = useCallback(() => {
    loading.current?.abort();
    const control = new AbortController();
    loading.current = control;
    fetchEmbeddedApp(workspaceId, appId, control.signal).then(
      (next) => {
        if (control.signal.aborted) return;
        // The same object as long as it says the same, so that nothing in it renders anew.
        setFound((now) =>
          JSON.stringify(now) === JSON.stringify(next) ? now : next,
        );
        setProblem(next ? null : "hidden");
      },
      () => {
        if (!control.signal.aborted) setProblem("failed");
      },
    );
  }, [workspaceId, appId]);
  // Its blocks load anew with the same occasions, and may just have found that they show nothing any more.
  const ownRound = useRound();
  useEffect(load, [load, round, ownRound]);
  useEffect(() => () => loading.current?.abort(), []);
  const isHidden = problem === "hidden";
  const tellHidden = useEffectEvent(onHidden);
  useEffect(() => {
    if (isHidden) tellHidden();
  }, [isHidden]);

  const [openedId, setOpened] = useState<string | null>(null);
  if (isHidden) {
    return (
      <p data-live-bar aria-busy={false}>
        App: Keine Berechtigung
      </p>
    );
  }
  if (!found) {
    return (
      <EmbeddedAppFrame name={name} look={null} isBusy={!problem}>
        {problem && <LoadFailed onRetry={load} />}
      </EmbeddedAppFrame>
    );
  }

  const { app, address } = found;
  const pageOf = (id: string | null | undefined) =>
    app.pages.find((page) => page.id === id);
  const start = pageOf(startId) ?? app.pages[0];
  const page = pageOf(openedId) ?? start;
  const canPlace =
    setStart !== undefined && !isPageLocked && app.pages.length > 1;
  const signOf = ({ symbol }: OpenAppPage) => knownSymbol(symbol ?? null);
  return (
    <EmbeddedAppFrame
      name={app.name}
      look={app}
      bar={
        <>
          <AppPages
            pages={app.pages.map((page) => ({
              id: page.id,
              name: page.name,
              icon: signOf(page),
            }))}
            current={page?.id}
            onOpen={setOpened}
            className="order-last w-full min-w-0 @min-[40rem]:order-none @min-[40rem]:w-auto @min-[40rem]:flex-1"
          />
          <span className="ml-auto flex shrink-0 items-center">
            <Link
              href={appAddressPath(address, page?.id)}
              prefetch={false}
              aria-label={`App „${app.name}“ öffnen`}
              className={buttonClass("quiet")}
            >
              Öffnen
            </Link>
            {canPlace && (
              <Menu
                label={`App „${app.name}“ auf dieser Seite`}
                look="quiet"
                items={app.pages.map((page) => {
                  const icon = signOf(page);
                  return {
                    id: page.id,
                    label: page.name,
                    group: "Startseite der App",
                    checked: page.id === start?.id,
                    ...(icon
                      ? { sign: <LibraryIcon name={icon} /> }
                      : { icon: "page" as const }),
                  };
                })}
                onSelect={(id) => {
                  setStart(id);
                  setOpened(null);
                }}
              />
            )}
          </span>
        </>
      }
    >
      {problem && <LoadFailed isOld onRetry={load} />}
      {page ? (
        <EmbeddedPage key={page.id} found={found} page={page} />
      ) : (
        <EmptyState title="Noch keine Seiten">
          Diese App zeigt dir noch nichts.
        </EmptyState>
      )}
    </EmbeddedAppFrame>
  );
}

function EmbeddedPage({
  found: {
    app: { id: appId, fields, timeZone },
    account: { id, name },
  },
  page,
}: {
  found: EmbeddedApp;
  page: OpenAppPage;
}) {
  const data = useMemo(
    () => apiAppData(appId, page.id, { id, name }),
    [appId, page.id, id, name],
  );
  const [entryId, open] = useState<string | null>(null);
  return (
    <AppPageBlocks
      page={page}
      fields={fields}
      timeZone={timeZone}
      data={data}
      choice={{ id: entryId, open, close: () => open(null) }}
    />
  );
}
