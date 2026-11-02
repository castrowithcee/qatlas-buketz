// Creates the first instance admin. In the container:
//   docker compose exec app node create-admin.js --email <address> [--name <name>]
import { parseArgs } from "node:util";
import {
  BootstrapError,
  bootstrapInstanceAdmin,
  welcomeMailText,
} from "@/lib/auth/bootstrap";
import { createAuth } from "@/lib/auth/server";
import { closePool } from "@/lib/db";
import { errorFields } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";

const MESSAGES: Record<BootstrapError["reason"], string> = {
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  admin_exists:
    "Es gibt bereits einen Instanz-Admin. Der Befehl legt nur den ersten an.",
  account_exists: "Zu dieser E-Mail-Adresse gibt es bereits ein Konto.",
};

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { email: { type: "string" }, name: { type: "string" } },
    strict: true,
  });
  if (!values.email) {
    console.error(
      "Aufruf: node create-admin.js --email <Adresse> [--name <Name>]",
    );
    return 2;
  }

  let mailFailed = false;
  const auth = createAuth({
    // Await the mail so that a delivery failure is reported here.
    deliverInBackground: false,
    passwordMailText: welcomeMailText,
    sendMail: async (mail: Mail) => {
      try {
        await sendMail(mail);
      } catch (error) {
        mailFailed = true;
        console.error("Mailversand fehlgeschlagen:", errorFields(error));
        throw error;
      }
    },
  });

  try {
    const result = await bootstrapInstanceAdmin(auth, {
      email: values.email,
      name: values.name ?? "",
    });
    if (mailFailed) {
      console.error(
        "Das Konto ist angelegt, aber die Mail zum Festlegen des Passworts ging nicht raus. " +
          "SMTP-Einstellungen prüfen und den Befehl mit derselben Adresse erneut ausführen.",
      );
      return 1;
    }
    console.log(
      result === "created"
        ? "Instanz-Admin angelegt. Die Mail zum Festlegen des Passworts ist unterwegs (Link gilt eine Stunde)."
        : "Instanz-Admin bestand schon ohne Passwort. Ein neuer Link ist unterwegs (gilt eine Stunde).",
    );
    return 0;
  } catch (error) {
    if (error instanceof BootstrapError) {
      console.error(MESSAGES[error.reason]);
      return 1;
    }
    console.error("Fehler:", errorFields(error));
    return 1;
  } finally {
    await closePool();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error("Fehler:", errorFields(error));
    process.exit(1);
  },
);
