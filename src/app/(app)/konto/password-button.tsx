"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { SettingsRow } from "@/app/_ui/settings-list";
import { RevokeTokensCheck } from "@/app/_ui/revoke-tokens-check";
import { authClient } from "@/lib/auth/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import { tooManyAttempts } from "@/lib/rate-limit/wait";

export function PasswordButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ revokeTokens: boolean }>();

  async function send(form: FormData) {
    const newPassword = String(form.get("password"));
    if (newPassword !== String(form.get("repeat"))) {
      return setError("Die beiden neuen Eingaben stimmen nicht überein.");
    }
    setError(undefined);
    const choice = { revokeTokens: form.has("revokeTokens") };
    const changed = await authClient.changePassword({
      currentPassword: String(form.get("current")),
      newPassword,
      ...choice,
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
    setOpen(false);
    setDone(choice);
    router.refresh();
  }

  return (
    <SettingsRow
      title="Passwort"
      action={
        <Button
          label="Passwort ändern"
          className="noscript:hidden"
          onClick={() => {
            setError(undefined);
            setDone(undefined);
            setOpen(true);
          }}
        >
          Ändern
        </Button>
      }
    >
      <span>
        Ein neues Passwort beendet alle anderen Sitzungen. Deine Tokens gelten
        weiter, außer du widerrufst sie dabei.
      </span>
      {done && (
        <Notice tone="info">
          Dein Passwort ist geändert. Alle anderen Sitzungen sind beendet.{" "}
          {done.revokeTokens
            ? "Alle Tokens sind widerrufen."
            : "Deine Tokens gelten weiter."}
        </Notice>
      )}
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
          <RevokeTokensCheck />
        </FormSheet>
      )}
    </SettingsRow>
  );
}
