"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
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
  /** Null for what is no text, of which the page would be a jumble as well. */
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

  if (!source) {
    return (
      <Notice>
        {source === null
          ? "Die Vorschau ist nicht möglich. Lade die Datei herunter."
          : "Vorschau wird geladen."}
      </Notice>
    );
  }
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
        {source.missing?.scripts && !isRunning && (
          <p role="note" className="text-muted text-sm">
            Diese Datei enthält Skripte. Hier laufen sie nicht
            {canRun ? `, erst mit „Ausführen“. ${RUN_REACH}` : "."}
          </p>
        )}
        {source.missing?.loaded && (
          <p role="note" className="text-muted text-sm">
            Diese Datei lädt Inhalte nach, etwa Bilder, Stile oder andere
            Seiten. Hier erscheinen sie nicht.
          </p>
        )}
        <div className="flex h-[65dvh] min-h-64 min-w-0 flex-col">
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
        <SourceText name={name} source={source} />
      </div>
      {isFull && (
        <FullScreen name={name} action={run} onClose={() => setFull(false)}>
          <Frame id={id} name={name} />
        </FullScreen>
      )}
    </div>
  );
}

/** Neither a policy nor a header keeps scripts in these browsers from WebRTC and from connecting ahead. */
const RUN_REACH =
  "Auf Qatlas One haben sie dort keinen Zugriff. In Firefox, in Safari und in jedem Browser auf iPhone und iPad können sie aber ins Internet senden, was in der Datei steht oder du in sie eingibst.";

/** A file without colours of its own counts on a white page, whatever the theme. */
const FRAME =
  "bg-bg border-line min-h-0 w-full flex-1 border scheme-light outline-offset-[-2px]";

function PageFrame({ id, name }: { id: string; name: string }) {
  // Browsers say only there what they load a page for, and the server frames nothing without.
  if (!window.isSecureContext) {
    return (
      <Notice>
        Die Vorschau gibt es nur über eine verschlüsselte Verbindung (HTTPS).
      </Notice>
    );
  }
  return (
    <iframe
      sandbox=""
      referrerPolicy="no-referrer"
      src={htmlPagePath(id)}
      title={`Vorschau von „${name}“`}
      className={FRAME}
    />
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
        Die Skripte dieser Datei laufen von einer eigenen Adresse. {RUN_REACH}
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
