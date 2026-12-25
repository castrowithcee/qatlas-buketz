"use client";

import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { tooManyAttempts } from "@/lib/rate-limit/wait";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";

type Enrollment = { uri: string; secret: string; backupCodes: string[] };

export function TotpSetup({ next }: { next: string }) {
  const [enrollment, setEnrollment] = useState<Enrollment>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    const { data, error } = await authClient.twoFactor.enable({
      password: String(form.get("password")),
    });
    setBusy(false);
    if (error?.status === 429) return setError(tooManyAttempts(error));
    if (error || !data || !("totpURI" in data) || !data.totpURI) {
      return setError("Das Passwort stimmt nicht.");
    }
    setEnrollment({
      uri: data.totpURI,
      secret: new URL(data.totpURI).searchParams.get("secret") ?? "",
      backupCodes: data.backupCodes ?? [],
    });
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    const { error } = await authClient.twoFactor.verifyTotp({
      code: String(form.get("code")).replace(/\s/g, ""),
    });
    setBusy(false);
    if (error?.status === 429) return setError(tooManyAttempts(error));
    if (error) return setError("Der Code stimmt nicht. Versuche es erneut.");
    window.location.assign(next);
  }

  if (!enrollment) {
    return (
      <form onSubmit={start} className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Schritt 1: Bestätigen</h2>
        <p className="text-sm">
          Bestätige mit deinem Passwort, um eine Authenticator-App zu verbinden.
        </p>
        <Field
          label="Passwort"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        {error && <Notice tone="error">{error}</Notice>}
        <SubmitButton busy={busy}>Weiter</SubmitButton>
      </form>
    );
  }

  return (
    <form onSubmit={confirm} className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Schritt 2: App verbinden</h2>
      <p className="text-sm">
        Füge in deiner Authenticator-App ein Konto hinzu, über{" "}
        <a href={enrollment.uri} className="underline">
          diesen Link
        </a>{" "}
        oder mit dem Schlüssel:
      </p>
      <code className="border-line rounded-box border p-3 text-sm break-all">
        {enrollment.secret}
      </code>
      <p className="text-sm">
        Bewahre diese Backup-Codes sicher auf. Jeder gilt einmal, falls die App
        nicht verfügbar ist:
      </p>
      <ul className="border-line rounded-box grid grid-cols-2 gap-1 border p-3 font-mono text-sm">
        {enrollment.backupCodes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <Field
        label="Code aus der App"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
      />
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy}>Bestätigen</SubmitButton>
    </form>
  );
}
