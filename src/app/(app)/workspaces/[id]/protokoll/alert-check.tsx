"use client";

import { useEffect, useRef, useState } from "react";
import { Button, type ButtonLook } from "@/app/_ui/button";
import { notificationsRead } from "@/app/_ui/unread";
import type { AuditCheck } from "@/lib/audit";
import { checkAlertAction, muteAlertAction } from "./alert-actions";
import { moreCameText, MUTE_LABEL, MUTED } from "./alert-text";

const FAILED = "Das hat nicht geklappt. Versuche es noch einmal.";
const DONE = "Als geprüft vermerkt. Der Vorgang bleibt im Protokoll.";

/** Marks an alert as checked and tells what came of it. */
export function useCheck(
  workspaceId: string,
  onChecked?: (check: AuditCheck) => void,
) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function check({ id, contents }: { id: string; contents: number }) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const result = await checkAlertAction(workspaceId, id, contents).catch(
      () => null,
    );
    setBusy(false);
    if (!result) return setMessage(FAILED);
    if (result.status === "changed") {
      return setMessage(moreCameText(result.alert.contents));
    }
    // The server has ended the notifications: the bell asks again.
    notificationsRead([]);
    onChecked?.(result.alert);
    setMessage(DONE);
  }
  return { busy, message, check };
}

/** The live region stays in the page, and takes the focus of the button that is gone. */
export function CheckMessage({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (text) ref.current?.focus();
  }, [text]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className={text ? "text-sm break-words" : "sr-only"}
    >
      {text}
    </p>
  );
}

export function CheckButton({
  busy,
  onClick,
  look,
  className,
}: {
  busy: boolean;
  onClick: () => void;
  look?: ButtonLook;
  className?: string;
}) {
  return (
    <Button
      icon="check"
      look={look}
      className={className}
      aria-disabled={busy}
      onClick={onClick}
    >
      Geprüft
    </Button>
  );
}

/** Of an open line of the log. */
export function LineCheck({
  workspaceId,
  alert,
  onChecked,
}: {
  workspaceId: string;
  alert: AuditCheck;
  onChecked: (check: AuditCheck) => void;
}) {
  const { busy, message, check } = useCheck(workspaceId, onChecked);
  return (
    <>
      <CheckMessage text={message} />
      {alert.checkedAt === null && (
        <div className="flex flex-wrap">
          <CheckButton busy={busy} onClick={() => void check(alert)} />
        </div>
      )}
    </>
  );
}

/** Of an open line by a token that still tells of this kind of action. */
export function LineMute({
  workspaceId,
  alertId,
}: {
  workspaceId: string;
  alertId: string;
}) {
  const [state, setState] = useState<"open" | "busy" | "done">("open");
  const [message, setMessage] = useState("");
  async function mute() {
    if (state !== "open") return;
    setState("busy");
    setMessage("");
    const done = await muteAlertAction(workspaceId, alertId).catch(() => false);
    setState(done ? "done" : "open");
    setMessage(done ? MUTED : FAILED);
  }
  return (
    <>
      <CheckMessage text={message} />
      {state !== "done" && (
        <div className="flex flex-wrap">
          <Button
            icon="bellOff"
            aria-disabled={state === "busy"}
            onClick={() => void mute()}
          >
            {MUTE_LABEL}
          </Button>
        </div>
      )}
    </>
  );
}
