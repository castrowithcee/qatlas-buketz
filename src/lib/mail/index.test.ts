import { describe, expect, it } from "vitest";
import { readSmtpConfig } from "@/lib/mail";

const base = { SMTP_HOST: "mailpit", MAIL_FROM: "Qatlas One <b@example.org>" };

describe("readSmtpConfig", () => {
  it("defaults port and TLS mode, treating empty values as unset", () => {
    expect(
      readSmtpConfig({
        ...base,
        SMTP_PORT: "",
        SMTP_USER: "",
        SMTP_PASSWORD: "",
      }),
    ).toEqual({
      host: "mailpit",
      port: 587,
      secure: false,
      user: undefined,
      password: undefined,
      from: "Qatlas One <b@example.org>",
    });
    expect(readSmtpConfig({ ...base, SMTP_SECURE: "true" }).port).toBe(465);
  });

  it("names missing or invalid values", () => {
    expect(() => readSmtpConfig({ MAIL_FROM: "x" })).toThrow("SMTP_HOST");
    expect(() => readSmtpConfig({ SMTP_HOST: "h" })).toThrow("MAIL_FROM");
    expect(() => readSmtpConfig({ ...base, SMTP_PORT: "x" })).toThrow(
      "SMTP_PORT",
    );
    expect(() => readSmtpConfig({ ...base, SMTP_SECURE: "yes" })).toThrow(
      "SMTP_SECURE",
    );
  });
});
