"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { authClient } from "@/lib/auth/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import { tooManyAttempts } from "@/lib/rate-limit/wait";

export function PasswordButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ tone: "info" | "error"; text: string }>();

  async function send(form: FormData) {
    const newPassword = String(form.get("password"));
    if (newPassword !== String(form.get("repeat"))) {
      return setError("Die beiden neuen Eingaben stimmen nicht überein.");
    }
    setError(undefined);
    const changed = await authClient.changePassword({
      currentPassword: String(form.get("current")),
      newPassword,
    });
    if (changed.error) {
      const { status, code } = changed.error;
      return setError(
        status === 429
          ? tooManyAttempts(changed.error)
          : code === "INVALID_PASSWORD"
            ? "Das bisherige Passwort stimmt nicht."
            : "Das Passwort wurde nicht geändert. Versuche es erneut.",
      );
    }
    // In a request of its own: the change itself can only end all sessions and open a new one, and this device
    // would lose its notifications.
    const ended = await authClient.revokeOtherSessions();
    setOpen(false);
    setDone(
      ended.error
        ? {
            tone: "error",
            text: "Dein Passwort ist geändert. Die anderen Sitzungen laufen noch, beende sie unter „Sitzungen“.",
          }
        : {
            tone: "info",
            text: "Dein Passwort ist geändert. Alle anderen Sitzungen sind beendet.",
          },
    );
    router.refresh();
  }

  return (
    <>
      {done && <Notice tone={done.tone}>{done.text}</Notice>}
      <Button
        className="self-start noscript:hidden"
        onClick={() => {
          setError(undefined);
          setDone(undefined);
          setOpen(true);
        }}
      >
        Passwort ändern
      </Button>
      {open && (
        <FormSheet
          title="Passwort ändern"
          submit="Passwort speichern"
          error={error}
          onSend={send}
          onClose={() => setOpen(false)}
        >
          <Field
            label="Bisheriges Passwort"
            name="current"
            type="password"
            autoComplete="current-password"
            maxLength={PASSWORD_MAX_LENGTH}
            required
          />
          <Field
            label={`Neues Passwort (mindestens ${PASSWORD_MIN_LENGTH} Zeichen)`}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            required
          />
          <Field
            label="Neues Passwort wiederholen"
            name="repeat"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            required
          />
        </FormSheet>
      )}
    </>
  );
}
