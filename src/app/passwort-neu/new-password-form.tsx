"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import {
  appAddressPath,
  FORGOT_PASSWORD_PATH,
  passwordPath,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { tooManyAttempts } from "@/lib/rate-limit/wait";
import { Field, Notice, SubmitButton } from "../_ui/form";
import { RevokeTokensCheck } from "../_ui/revoke-tokens-check";

export function NewPasswordForm({
  token,
  app,
}: {
  token?: string;
  /** The address of the app whose sign-in the way began at. */
  app: string | null;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string>();
  const [tokensRevoked, setTokensRevoked] = useState(false);

  if (!token) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="error">
          Der Link ist ungültig oder abgelaufen. Fordere einen neuen an.
        </Notice>
        <Link
          href={passwordPath(FORGOT_PASSWORD_PATH, app)}
          className="text-sm underline"
        >
          Neuen Link anfordern
        </Link>
      </div>
    );
  }

  if (state === "done") {
    return (
      <div className="flex flex-col gap-4">
        <Notice>
          Dein neues Passwort ist gespeichert.
          {tokensRevoked && " Alle Tokens sind widerrufen."}
        </Notice>
        <Link
          href={app ? appAddressPath(app) : SIGN_IN_PATH}
          className="text-sm underline"
        >
          Zur Anmeldung
        </Link>
      </div>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("password"));
    if (newPassword !== String(form.get("repeat"))) {
      return setError("Die beiden Eingaben stimmen nicht überein.");
    }
    setState("busy");
    setError(undefined);
    const choice = { revokeTokens: form.has("revokeTokens") };
    const { error } = await authClient.resetPassword({
      newPassword,
      token,
      ...choice,
    });
    if (error) {
      setState("idle");
      return setError(
        error.status === 429
          ? tooManyAttempts(error)
          : "Das Passwort wurde nicht gespeichert. Der Link ist womöglich abgelaufen.",
      );
    }
    setTokensRevoked(choice.revokeTokens);
    setState("done");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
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
        label="Passwort wiederholen"
        name="repeat"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        required
      />
      <RevokeTokensCheck />
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={state === "busy"}>Passwort speichern</SubmitButton>
    </form>
  );
}
