import type { LimitValues } from "@/lib/rate-limit/values";

export const API_LIMIT_FIELDS = [
  ["requests", "Anfragen je Minute und Token"],
  ["changes", "Geänderte Objekte je Minute und Token"],
  ["concurrent", "Gleichzeitige Anfragen je Token"],
  ["search", "Suchen je Minute und Token"],
  ["exports", "Exporte je Minute und Token"],
  ["appRequests", "Anfragen der Oberfläche je Minute und Konto"],
] as const satisfies readonly (readonly [keyof LimitValues, string])[];

export type ApiLimitTexts = Record<keyof LimitValues, string>;

export const apiLimitTexts = (
  valueOf: (name: keyof LimitValues) => unknown,
): ApiLimitTexts =>
  Object.fromEntries(
    API_LIMIT_FIELDS.map(([name]) => [
      name,
      String(valueOf(name) ?? "").trim(),
    ]),
  ) as ApiLimitTexts;
