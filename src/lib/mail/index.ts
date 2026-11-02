import nodemailer, { type Transporter } from "nodemailer";

/** Outgoing mail over SMTP. Never log recipients' links or bodies: they may carry tokens. */

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
};

export type Mail = { to: string; subject: string; text: string };

export function readSmtpConfig(
  env: Record<string, string | undefined> = process.env,
): SmtpConfig {
  const host = env.SMTP_HOST;
  if (!host) throw new Error("Environment variable SMTP_HOST is missing");
  const from = env.MAIL_FROM;
  if (!from) throw new Error("Environment variable MAIL_FROM is missing");
  if (env.SMTP_SECURE && !["true", "false"].includes(env.SMTP_SECURE)) {
    throw new Error("Environment variable SMTP_SECURE must be true or false");
  }
  const secure = env.SMTP_SECURE === "true";
  // Empty counts as unset: compose passes unset variables as empty strings.
  const port = Number(env.SMTP_PORT || (secure ? "465" : "587"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("Environment variable SMTP_PORT is not a valid port");
  }
  return {
    host,
    port,
    secure,
    user: env.SMTP_USER || undefined,
    password: env.SMTP_PASSWORD || undefined,
    from,
  };
}

let transporter: Transporter | undefined;
let from: string | undefined;

function getTransporter(): Transporter {
  if (!transporter) {
    const config = readSmtpConfig();
    from = config.from;
    transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth:
        config.user && config.password
          ? { user: config.user, pass: config.password }
          : undefined,
    });
  }
  return transporter;
}

export async function sendMail(mail: Mail): Promise<void> {
  const transport = getTransporter();
  await transport.sendMail({ from, ...mail });
}
