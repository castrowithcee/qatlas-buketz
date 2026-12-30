import Link from "next/link";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { AppPublicationState } from "@/lib/apps";
import { Button } from "../button";
import { Icon } from "../icons";
import { Menu } from "../menu";
import { LookTile } from "../symbol";

/** How wide the page is shown in the editor. */
export const DEVICES = [
  { id: "desktop", label: "Rechner", width: "max-w-[75.25rem]" },
  { id: "tablet", label: "Tablet", width: "max-w-[48rem]" },
  { id: "phone", label: "Handy", width: "max-w-[23.4375rem]" },
] as const;
export type Device = (typeof DEVICES)[number]["id"];

const DEVICE_LABEL = "Vorschaugröße";
/** From this width on the head has room for all of it. */
const WIDE_REM = 64;

/** Whether the head has that room, by the size that the text has: enlarged text needs more of it. */
function useWide(ref: RefObject<HTMLElement | null>): boolean {
  const [isWide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current!;
    const measure = () => {
      const rem = getComputedStyle(document.documentElement).fontSize;
      setWide(element.offsetWidth >= WIDE_REM * parseFloat(rem));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return isWide;
}

export function publicationText(
  publication: AppPublicationState,
  isSaved: boolean,
): string {
  if (publication === "never") return "Entwurf";
  return publication === "changed" || !isSaved
    ? "Änderungen nicht veröffentlicht"
    : "Veröffentlicht";
}

/** The head of the editor. It never wraps: what has no room in a narrow window stands in the menu. */
export function EditorHead({
  app,
  leave,
  canUndo,
  canRedo,
  onStep,
  device,
  onDevice,
  publication,
  saveStatus,
  blockedReason,
  onPublish,
  onView,
  onAccess,
  onVersions,
  toggles,
}: {
  app: { name: string; icon: string | null; color: string | null };
  /** The link out of the editor. */
  leave: {
    href: string;
    onNavigate: (event: { preventDefault(): void }) => void;
  };
  canUndo: boolean;
  canRedo: boolean;
  onStep: (type: "undo" | "redo") => void;
  device: Device;
  onDevice: (device: Device) => void;
  publication: string;
  saveStatus: ReactNode;
  /** Why there is nothing to publish, null when there is. */
  blockedReason: string | null;
  onPublish: () => void;
  onView: () => void;
  onAccess: () => void;
  onVersions: () => void;
  toggles: ReactNode;
}) {
  const head = useRef<HTMLElement>(null);
  const isWide = useWide(head);
  return (
    <header
      ref={head}
      className="border-line bg-bg flex min-w-0 items-center gap-2 border-b pt-[calc(env(safe-area-inset-top)+0.375rem)] pr-[calc(env(safe-area-inset-right)+0.625rem)] pb-1.5 pl-[calc(env(safe-area-inset-left)+0.625rem)]"
    >
      <Link
        href={leave.href}
        prefetch={false}
        aria-label="Editor verlassen"
        data-tip="Editor verlassen"
        onNavigate={leave.onNavigate}
        className="text-muted hover:bg-hover hover:text-fg rounded-control flex size-[32px] min-h-0! min-w-0! shrink-0 items-center justify-center pointer-coarse:size-[44px]"
      >
        <Icon name="back" />
      </Link>
      <span className="max-lg:hidden">
        <LookTile
          kind="base"
          name={app.name}
          look={{ icon: app.icon, color: app.color, image: null }}
          fallback="appWindow"
        />
      </span>
      <h1
        data-tip={app.name}
        className="min-w-0 flex-1 truncate text-base leading-5 font-semibold"
      >
        {app.name}
      </h1>
      <Button
        look="quiet"
        icon="undo"
        label="Rückgängig"
        disabled={!canUndo}
        onClick={() => onStep("undo")}
      />
      <Button
        look="quiet"
        icon="redo"
        label="Wiederholen"
        disabled={!canRedo}
        onClick={() => onStep("redo")}
      />
      {isWide ? (
        <div
          role="group"
          aria-label={DEVICE_LABEL}
          className="border-control rounded-control flex shrink-0 gap-0.5 border p-0.5"
        >
          {DEVICES.map(({ id, label }) => (
            <Button
              key={id}
              look="quiet"
              aria-pressed={device === id}
              onClick={() => onDevice(id)}
              className="aria-pressed:bg-active aria-pressed:text-fg text-sm pointer-coarse:min-h-11"
            >
              {label}
            </Button>
          ))}
        </div>
      ) : (
        <Menu
          label={DEVICE_LABEL}
          icon="monitor"
          look="quiet"
          value={device}
          items={DEVICES.map(({ id, label }) => ({ id, label }))}
          onSelect={(id) => onDevice(id as Device)}
        />
      )}
      <div className="flex max-w-44 min-w-0 shrink flex-col items-end overflow-hidden text-right text-xs leading-4">
        <span data-publication className="text-muted">
          {publication}
        </span>
        {saveStatus}
      </div>
      {isWide && (
        <>
          <Button
            aria-haspopup="dialog"
            onClick={onAccess}
            className="shrink-0"
          >
            Zugang
          </Button>
          <Button onClick={onView} className="shrink-0">
            Ansehen
          </Button>
        </>
      )}
      <Button
        look="primary"
        aria-haspopup="dialog"
        // Not disabled, so that it can say why and keeps the focus.
        aria-disabled={blockedReason !== null}
        aria-describedby={blockedReason ? "app-publish-why" : undefined}
        data-tip={blockedReason ?? undefined}
        onClick={onPublish}
        className="shrink-0 aria-disabled:opacity-60"
      >
        Veröffentlichen
      </Button>
      {blockedReason && (
        <span id="app-publish-why" className="sr-only">
          {blockedReason}
        </span>
      )}
      <Menu
        label="Weitere Aktionen"
        look="quiet"
        items={[
          ...(isWide
            ? []
            : [
                { id: "view", label: "Ansehen", icon: "eye" as const },
                { id: "access", label: "Zugang", icon: "users" as const },
              ]),
          {
            id: "versions",
            label: "Frühere Fassungen",
            icon: "history" as const,
          },
        ]}
        onSelect={(id) =>
          ({ view: onView, access: onAccess, versions: onVersions })[
            id as "view" | "access" | "versions"
          ]()
        }
      />
      {toggles}
    </header>
  );
}
