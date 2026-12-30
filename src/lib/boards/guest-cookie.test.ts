import { afterEach, expect, it, vi } from "vitest";
import {
  guestCookieOnly,
  guestCookies,
  readGuestSession,
} from "./guest-cookie";

const LINK = "0B0C9A52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const guest = { linkId: LINK.toLowerCase(), boardId: "board" };
const from = (cookie: string) => new Headers(cookie ? { cookie } : {});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("goes only to the link and to the connection to its board", () => {
  vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test");
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.useFakeTimers({ now: 0 });
  const rest = "HttpOnly; SameSite=Strict; Secure";
  expect(
    guestCookies(LINK, guest, {
      value: "s",
      expiresAt: "1970-01-01T01:00:00.500Z",
    }),
  ).toEqual([
    `qatlas-one-gast=s; Path=/g/${LINK}; Max-Age=3600; ${rest}`,
    `qatlas-one-gast=s; Path=/collab/boards/board/gast/${guest.linkId}; Max-Age=3600; ${rest}`,
  ]);
  expect(guestCookies(LINK, guest, null)[0]).toBe(
    `qatlas-one-gast=; Path=/g/${LINK}; Max-Age=0; ${rest}`,
  );
  vi.stubEnv("PUBLIC_URL", "http://localhost:3000");
  expect(guestCookies(LINK, guest, null).join()).not.toContain("Secure");
});

it("is read without any other cookie", () => {
  const all = from(
    "qatlas-one.session_token=a.b; qatlas-one-gast=s; qatlas-one-theme=x",
  );
  expect(readGuestSession(all)).toBe("s");
  expect(guestCookieOnly(all)).toBe("qatlas-one-gast=s");
  for (const other of [
    "",
    "qatlas-one-gast=",
    "x-qatlas-one-gast=s",
    "qatlas-one=s",
  ]) {
    expect(readGuestSession(from(other)), other).toBeNull();
    expect(guestCookieOnly(from(other)), other).toBeNull();
  }
});
