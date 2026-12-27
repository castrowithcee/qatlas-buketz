"use client";

import {
  useActionState,
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { SwitchMark } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { SettingsRow } from "@/app/_ui/settings-list";
import { Sheet } from "@/app/_ui/sheet";
import type { SwitchState } from "./actions";

/**
 * A setting that is on or off. The switch shows what is stored and sends the opposite with the
 * version it was shown with, so that a change of somebody else is reported instead of overwritten.
 */
export function SwitchRow({
  title,
  name,
  on,
  version,
  change,
  hint,
}: {
  title: string;
  name: string;
  on: boolean;
  version: string | null;
  change: (previous: SwitchState, form: FormData) => Promise<SwitchState>;
  hint: ReactNode;
}) {
  const [state, action, pending] = useActionState(change, null);
  const id = useId();
  return (
    <SettingsRow
      title={title}
      action={
        <form action={action}>
          <input type="hidden" name="version" value={version ?? ""} />
          {!on && <input type="hidden" name={name} value="on" />}
          <button
            type="submit"
            role="switch"
            aria-checked={on}
            aria-label={title}
            aria-describedby={id}
            aria-busy={pending}
            // Not disabled while it waits: that would lose the focus.
            onClick={(event) => pending && event.preventDefault()}
            className="min-h-target min-w-target rounded-control flex items-center justify-center"
          >
            <SwitchMark on={on} />
          </button>
        </form>
      }
    >
      <p id={id}>{hint}</p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </SettingsRow>
  );
}

/** A setting that needs more than one value: its form lies in a window. */
export function WindowRow({
  title,
  window = title,
  hint,
  children,
}: {
  title: string;
  /** Title of the window. */
  window?: ComponentProps<typeof Sheet>["title"];
  hint: ReactNode;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <SettingsRow
      title={title}
      action={
        <div className="noscript:hidden">
          <Button
            aria-label={`${title} ändern`}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            Ändern
          </Button>
        </div>
      }
    >
      <p>{hint}</p>
      {isOpen && (
        <Sheet title={window} onClose={() => setOpen(false)} footer={null}>
          {children}
        </Sheet>
      )}
    </SettingsRow>
  );
}
