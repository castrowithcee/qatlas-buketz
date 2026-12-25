"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { htmlPagePath, htmlRunPath, htmlSourcePath } from "@/lib/auth/routes";
import type { TextPreview } from "@/lib/files/preview";
import { Button } from "../button";
import { Notice } from "../form";
import { closeRequests, useDialog } from "../sheet";
import { Tabs } from "../tabs";
import { useScript } from "../use-script";
import { SourceText } from "./source-text";

const TABS = [
  { id: "page", label: "Vorschau" },
  { id: "source", label: "Quelltext" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * An HTML file as a page, without its scripts and shut off from the app and the network, or as its
 * source. Where there is a second domain, it also runs with its scripts there, once somebody wants
 * that. Render it anew for a new version.
 */
export function HtmlPreview({
  id,
  name,
  source: given,
}: {
  id: string;
  name: string;
  /** It loads itself without. */
  source?: TextPreview;
}) {
  const isScripted = useScript();
  const [tab, setTab] = useState<Tab>("page");
  const [isFull, setFull] = useState(false);
  const [isRunning, setRunning] = useState(false);
  /** Null when there is none to show. */
  const [loaded, setLoaded] = useState<TextPreview | null>();
  const base = useId();
  const panelId = (of: Tab) => `${base}-${of}`;
  const source = given ?? loaded;
  const isMissing = !given;
  // Only there the second domain knows a frame, see PageFrame.
  const canRun = isScripted && window.isSecureContext && source?.canRun;
  const Frame = isRunning ? RunFrame : PageFrame;
  const run = canRun ? (
    <Button
      icon={isRunning ? "close" : "play"}
      onClick={() => setRunning(!isRunning)}
    >
      {isRunning ? "Beenden" : "Ausführen"}
    </Button>
  ) : null;

  useEffect(() => {
    if (!isMissing) return;
    const abort = new AbortController();
    fetch(htmlSourcePath(id), { signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((found) => !abort.signal.aborted && setLoaded(found));
    return () => abort.abort();
  }, [id, isMissing]);

  return (
    <div className="flex w-full min-w-0 flex-col gap-3 text-left">
      <div className="flex flex-wrap items-center justify-between gap-2 noscript:hidden">
        <Tabs
          label="Darstellung"
          options={[...TABS]}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setRunning(false);
          }}
          panelId={panelId}
        />
        {tab === "page" && (
          <div className="flex flex-wrap gap-2">
            {run}
            <Button icon="maximize" onClick={() => setFull(true)}>
              Vollbild
            </Button>
          </div>
        )}
      </div>
      <div
        role="tabpanel"
        id={panelId("page")}
        aria-label="Vorschau"
        hidden={tab !== "page"}
        className="flex min-w-0 flex-col gap-2 noscript:hidden"
      >
        {source?.missing?.scripts && !isRunning && (
          <p role="note" className="text-muted text-sm">
            Diese Datei enthält Skripte. Hier laufen sie nicht
            {canRun ? ", erst mit „Ausführen“." : "."}
          </p>
        )}
        {source?.missing?.loaded && (
          <p role="note" className="text-muted text-sm">
            Diese Datei lädt Inhalte nach, etwa Bilder, Stile oder andere
            Seiten. Hier erscheinen sie nicht.
          </p>
        )}
        <div className="flex h-[65dvh] min-h-64 min-w-0 flex-col gap-2">
          {/* It never runs twice at once. */}
          {isScripted && tab === "page" && !(isRunning && isFull) && (
            <Frame id={id} name={name} />
          )}
        </div>
      </div>
      <div
        role="tabpanel"
        id={panelId("source")}
        aria-label="Quelltext"
        // Without a script it is all there is.
        className={
          tab === "source" ? "min-w-0" : "hidden min-w-0 noscript:block"
        }
      >
        {source ? (
          <SourceText name={name} source={source} />
        ) : (
          <Notice>
            {source === null
              ? "Der Quelltext lässt sich nicht anzeigen. Lade die Datei herunter."
              : "Quelltext wird geladen."}
          </Notice>
        )}
      </div>
      {isFull && (
        <FullScreen name={name} action={run} onClose={() => setFull(false)}>
          <Frame id={id} name={name} />
        </FullScreen>
      )}
    </div>
  );
}

/** A file without colours of its own counts on a white page, whatever the theme. */
const FRAME =
  "bg-bg border-line min-h-0 w-full flex-1 border scheme-light outline-offset-[-2px]";

function PageFrame({ id, name }: { id: string; name: string }) {
  const area = useRef<HTMLDivElement>(null);
  const loads = useRef(0);
  const [lost, setLost] = useState(0);

  // The policy of the app stops a link in the file, but some browsers put an error in its place.
  function onLoad({ currentTarget }: SyntheticEvent) {
    loads.current += 1;
    // Only who is in the frame can have followed a link. Anything else must not load for ever.
    if (loads.current === 1 || document.activeElement !== currentTarget) return;
    loads.current = 0;
    setLost(lost + 1);
    area.current!.focus();
  }

  // Browsers say only there what they load a page for, and the server frames nothing without.
  if (!window.isSecureContext) {
    return (
      <Notice>
        Die Vorschau gibt es nur über eine verschlüsselte Verbindung (HTTPS).
      </Notice>
    );
  }
  return (
    <div
      ref={area}
      tabIndex={-1}
      className="flex min-h-0 w-full flex-1 flex-col gap-2 outline-none"
    >
      <p role="status" className="text-muted text-sm empty:hidden">
        {lost > 0 && "Links aus der Datei öffnen sich hier nicht."}
      </p>
      <iframe
        key={lost}
        sandbox=""
        referrerPolicy="no-referrer"
        src={htmlPagePath(id)}
        title={`Vorschau von „${name}“`}
        onLoad={onLoad}
        className={FRAME}
      />
    </div>
  );
}

/** The file with its scripts. Its address holds only for a moment, so each frame asks for one of its own. */
function RunFrame({ id, name }: { id: string; name: string }) {
  /** Null when there is none. */
  const [address, setAddress] = useState<string | null>();

  useEffect(() => {
    const abort = new AbortController();
    fetch(htmlRunPath(id), { method: "POST", signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((run) => !abort.signal.aborted && setAddress(run?.url ?? null));
    return () => abort.abort();
  }, [id]);

  if (address === null) {
    return (
      <Notice tone="error">
        Die Datei lässt sich gerade nicht ausführen. Beende sie und versuche es
        noch einmal.
      </Notice>
    );
  }
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2">
      <p role="note" className="text-muted text-sm">
        Die Skripte dieser Datei laufen von einer eigenen Adresse. Eingaben in
        die Datei landen nicht in Buketz.
      </p>
      {address && (
        // Nothing is sent to it, and nothing it sends is listened to.
        <iframe
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={address}
          title={`„${name}“ mit Skripten`}
          className={FRAME}
        />
      )}
    </div>
  );
}

function FullScreen({
  name,
  action,
  onClose,
  children,
}: {
  name: string;
  action: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useDialog();
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={`Vollbild von „${name}“`}
      {...closeRequests(onClose)}
      className="text-fg bg-bg m-0 h-dvh max-h-none w-full max-w-none flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] open:flex"
    >
      <header className="flex items-center justify-between gap-2 py-1 pr-2 pl-4">
        <h2 className="min-w-0 truncate text-base font-semibold">{name}</h2>
        <div className="flex shrink-0 gap-2">
          {action}
          <Button icon="minimize" compact onClick={onClose}>
            Vollbild beenden
          </Button>
        </div>
      </header>
      {children}
    </dialog>
  );
}
