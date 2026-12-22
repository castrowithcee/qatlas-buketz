"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { FORGOT_PASSWORD_PATH } from "@/lib/auth/routes";
import { Button } from "../_ui/button";
import { Field, Notice, SubmitButton } from "../_ui/form";

type Step = "password" | "totp" | "backup";

function errorText(status: number): string {
  if (status === 429) {
    return "Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.";
  }
  return "Die Anmeldung ist fehlgeschlagen. Prüfe deine Eingaben.";
}

export function SignInForm() {
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      if (step === "password") {
        const { data, error } = await authClient.signIn.email({
          email: String(form.get("email")),
          password: String(form.get("password")),
        });
        if (error) return setError(errorText(error.status));
        if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
          return setStep("totp");
        }
      } else {
        const code = String(form.get("code")).replace(/\s/g, "");
        const { error } =
          step === "totp"
            ? await authClient.twoFactor.verifyTotp({ code })
            : await authClient.twoFactor.verifyBackupCode({ code });
        if (error) return setError(errorText(error.status));
      }
      // Full navigation on purpose: nothing from before the sign-in stays in memory.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {step === "password" ? (
        <>
          <Field
            label="E-Mail"
            name="email"
            type="email"
            autoComplete="username"
            required
          />
          <Field
            label="Passwort"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </>
      ) : (
        <Field
          key={step}
          label={
            step === "totp" ? "Code aus der Authenticator-App" : "Backup-Code"
          }
          name="code"
          inputMode={step === "totp" ? "numeric" : "text"}
          autoComplete="one-time-code"
          required
          autoFocus
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <SubmitButton busy={busy}>
        {step === "password" ? "Anmelden" : "Bestätigen"}
      </SubmitButton>
      {step === "password" ? (
        <Link href={FORGOT_PASSWORD_PATH} className="text-sm underline">
          Passwort vergessen?
        </Link>
      ) : (
        <Button
          look="quiet"
          className="text-sm underline"
          onClick={() => setStep(step === "totp" ? "backup" : "totp")}
        >
          {step === "totp"
            ? "Backup-Code verwenden"
            : "Code aus der App verwenden"}
        </Button>
      )}
    </form>
  );
}
