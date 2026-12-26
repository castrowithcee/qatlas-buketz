"use client";

import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { TIME_ZONE_COOKIE } from "@/lib/accounts/time-zone-rules";
import { authClient } from "@/lib/auth/client";
import {
  FORGOT_PASSWORD_PATH,
  HOME_PATH,
  passwordPath,
  signInProtectionPath,
} from "@/lib/auth/routes";
import { BOT_PROOF_REQUIRED, type SignInProof } from "@/lib/auth/sign-in-proof";
import { proveWithoutTurnstile } from "@/lib/bot-protection/prove";
import { tooManyAttempts } from "@/lib/rate-limit/wait";
import { Button } from "../_ui/button";
import { Field, Notice, SubmitButton } from "../_ui/form";

/** Solves the challenge against bots only when the server asks for it. */
async function signIn(
  entered: { email: string; password: string },
  app: string | null,
) {
  const send = (proof: SignInProof) =>
    authClient.signIn.email({ ...entered, ...(app && { app }), ...proof });
  const answer = await send({});
  if (answer.error?.code !== BOT_PROOF_REQUIRED) return answer;
  const botProof = await proveWithoutTurnstile(signInProtectionPath(app)).catch(
    () => null,
  );
  return botProof === null ? answer : send({ botProof });
}

type Step = "password" | "totp" | "backup";

/** The same for an address with and without an account. */
function errorText(
  error: { status: number },
  step: Step,
  forgotPath: string,
): ReactNode {
  if (error.status !== 429) {
    return "Die Anmeldung ist fehlgeschlagen. Prüfe deine Eingaben.";
  }
  if (step !== "password") return tooManyAttempts(error);
  return (
    <>
      {tooManyAttempts(error)} Schneller geht es über{" "}
      <Link href={forgotPath} className="underline">
        Passwort vergessen
      </Link>
      .
    </>
  );
}

export function SignInForm({
  to = HOME_PATH,
  appAddress = null,
}: {
  /** Where it leads, a path that the server has made. */
  to?: string;
  /** Of the app whose sign-in it is. */
  appAddress?: string | null;
}) {
  const forgotPath = passwordPath(FORGOT_PASSWORD_PATH, appAddress);
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<ReactNode>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      // For the reminders of deadlines, unless a time zone was chosen.
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      document.cookie = `${TIME_ZONE_COOKIE}=${timeZone}; Path=/; Max-Age=600; SameSite=Lax`;
      if (step === "password") {
        const { data, error } = await signIn(
          {
            email: String(form.get("email")),
            password: String(form.get("password")),
          },
          appAddress,
        );
        if (error) return setError(errorText(error, step, forgotPath));
        if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
          return setStep("totp");
        }
      } else {
        const code = String(form.get("code")).replace(/\s/g, "");
        const { error } =
          step === "totp"
            ? await authClient.twoFactor.verifyTotp({ code })
            : await authClient.twoFactor.verifyBackupCode({ code });
        if (error) return setError(errorText(error, step, forgotPath));
      }
      // Full navigation on purpose: nothing from before the sign-in stays in memory.
      window.location.assign(to);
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
        <Link href={forgotPath} className="text-sm underline">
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
