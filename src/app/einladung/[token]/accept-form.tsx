"use client";

import { useState, type FormEvent } from "react";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import { INVITATION_ACCEPT_PATH } from "@/lib/auth/routes";
import { tooManyAttempts } from "@/lib/rate-limit/wait";
import { Field, Notice, SubmitButton } from "../../_ui/form";

function errorText(
  status: number,
  body: { error?: unknown; retryAfter?: unknown } = {},
): string {
  if (status === 429) return tooManyAttempts(body);
  const { error } = body;
  if (error === "weak_password") {
    return `Das Passwort muss ${PASSWORD_MIN_LENGTH} bis ${PASSWORD_MAX_LENGTH} Zeichen lang sein.`;
  }
  if (status === 400) {
    return "Die Einladung ist ungültig, abgelaufen oder schon benutzt.";
  }
  return "Das hat nicht geklappt. Bitte versuche es erneut.";
}

export function AcceptForm({ token, email }: { token: string; email: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (password !== String(form.get("repeat"))) {
      return setError("Die beiden Eingaben stimmen nicht überein.");
    }
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(INVITATION_ACCEPT_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      if (response.ok) {
        const { signIn } = (await response.json()) as { signIn: string };
        // Replaces the history entry that holds the token.
        return window.location.replace(signIn);
      }
      const body = (await response.json().catch(() => ({}))) as {
        error?: unknown;
      };
      setError(errorText(response.status, body));
    } catch {
      setError(errorText(0));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm">
        Lege das Passwort für dein Konto <strong>{email}</strong> fest.
      </p>
      {/* Lets password managers store the new password under this address. */}
      <input
        type="email"
        name="username"
        autoComplete="username"
        value={email}
        readOnly
        hidden
      />
      <Field
        label={`Passwort (mindestens ${PASSWORD_MIN_LENGTH} Zeichen)`}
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
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy}>Konto aktivieren</SubmitButton>
    </form>
  );
}
