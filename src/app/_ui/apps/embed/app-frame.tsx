import type { ReactNode } from "react";
import type { OpenApp } from "@/lib/apps";
import { LookTile } from "../../symbol";

/** Around an app on a page: as high as what it shows, and with some height until that is there. */
export function EmbeddedAppFrame({
  name,
  look,
  bar,
  isBusy = false,
  children,
}: {
  name: string;
  /** Null until it is known. */
  look: Pick<OpenApp, "icon" | "color"> | null;
  /** Beside its name. */
  bar?: ReactNode;
  isBusy?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={`App: ${name}`}
      aria-busy={isBusy}
      // In the editor no text of a block can be selected, but in a field it has to be.
      className={`border-line rounded-content bg-ground text-fg @container flex min-w-0 flex-col overflow-hidden border text-sm font-normal [&_:is(input,textarea)]:select-text ${isBusy ? "min-h-(--embedded)" : ""}`}
    >
      <div
        data-live-bar
        className="bg-bg border-line flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-1 pr-1.5 pl-3 @min-[40rem]:flex-nowrap"
      >
        <span className="flex min-h-9 min-w-0 flex-1 items-center gap-2 @min-[40rem]:max-w-[40%] @min-[40rem]:flex-none">
          <LookTile
            kind="base"
            name={name}
            look={{
              icon: look?.icon ?? null,
              color: look?.color ?? null,
              image: null,
            }}
            size="mark"
            fallback="appWindow"
          />
          <span className="min-w-0 font-semibold wrap-anywhere">{name}</span>
        </span>
        {bar}
      </div>
      <div
        // Otherwise a click beside the blocks would put the focus into the text around this one.
        tabIndex={-1}
        className="flex min-w-0 flex-1 flex-col gap-3 p-3 [--app-list:28rem] focus:outline-none"
      >
        {children}
      </div>
    </div>
  );
}
