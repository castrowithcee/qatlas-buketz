import { describe, expect, it } from "vitest";
import { readDbConfig } from "@/lib/db";

const base = {
  DB_HOST: "db",
  DB_NAME: "buketz",
  DB_USER: "buketz_app",
  DB_PASSWORD: "secret",
};

describe("readDbConfig", () => {
  it("reads the connection values and defaults the port", () => {
    expect(readDbConfig(base)).toEqual({
      host: "db",
      port: 5432,
      database: "buketz",
      user: "buketz_app",
      password: "secret",
    });
  });

  it("names the missing variable", () => {
    expect(() => readDbConfig({ ...base, DB_PASSWORD: undefined })).toThrow(
      "DB_PASSWORD",
    );
  });

  it("rejects an invalid port", () => {
    expect(() => readDbConfig({ ...base, DB_PORT: "abc" })).toThrow("DB_PORT");
  });
});
