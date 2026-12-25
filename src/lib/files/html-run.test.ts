import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HTML_RUN_MS,
  openHtmlRun,
  readHtmlRun,
  sealHtmlRun,
  startHtmlRun,
} from "./html-run";

const { getDownload, isAccountOpen } = vi.hoisted(() => ({
  getDownload: vi.fn(),
  isAccountOpen: vi.fn(),
}));
vi.mock("./index", () => ({ getDownload }));
vi.mock("@/lib/auth/account-state", () => ({ isAccountOpen }));

const SECRET = "x".repeat(32);
const RUN = {
  accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10",
  fileId: "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10",
  version: 3,
};
const file = {
  name: "seite.html",
  contentType: "application/octet-stream",
  version: 3,
  size: 5,
  scanStatus: "clean",
};
const found = (more: object = {}) =>
  getDownload.mockResolvedValue({ status: "ok", file: { ...file, ...more } });

beforeEach(() => {
  vi.stubEnv("PUBLIC_URL", "https://app.test");
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("HTML_PREVIEW_URL", "https://html.example");
  getDownload.mockReset();
  isAccountOpen.mockReset().mockResolvedValue(true);
  found();
});

describe("the address of a run", () => {
  it("holds for a minute", () => {
    const token = sealHtmlRun(RUN, 1_000);
    expect(HTML_RUN_MS).toBe(60_000);
    expect(readHtmlRun(token, 1_000)).toEqual(RUN);
    expect(readHtmlRun(token, 60_999)).toEqual(RUN);
    expect(readHtmlRun(token, 61_000)).toBeNull();
    expect(readHtmlRun(token)).toBeNull();
  });

  it("is never the same, and tells nothing of the account", () => {
    const token = sealHtmlRun(RUN);
    expect(sealHtmlRun(RUN)).not.toBe(token);
    const read = Buffer.from(token, "base64url").toString("latin1");
    expect(read).not.toContain(RUN.accountId);
    expect(read).not.toContain(RUN.fileId);
    expect(token).toMatch(/^[\w-]+$/);
  });

  it("is nothing once a single bit of it has changed", () => {
    const token = sealHtmlRun(RUN);
    const bytes = Buffer.from(token, "base64url");
    for (let at = 0; at < bytes.length; at++) {
      const changed = Buffer.from(bytes);
      changed[at]! ^= 1;
      expect(readHtmlRun(changed.toString("base64url")), String(at)).toBeNull();
    }
    for (const other of [
      "",
      "a",
      "a".repeat(100),
      token.slice(0, -1),
      token.slice(1),
      `${token}A`,
      `${token}=`,
      `${token}?a`,
      `${token}/`,
      `%20${token}`,
      `${token.slice(0, 5)}.${token.slice(5)}`,
      createHmac("sha256", SECRET).update(token).digest("base64url"),
    ]) {
      expect(readHtmlRun(other), other).toBeNull();
    }
  });
});

describe("starting an HTML file", () => {
  const actor = { accountId: RUN.accountId };

  it("gives an address on the second domain for the version the account sees", async () => {
    const url = (await startHtmlRun(actor, RUN.fileId))!;
    expect(url).toMatch(/^https:\/\/html\.example\/html\/[\w-]+$/);
    expect(getDownload).toHaveBeenCalledWith(actor, RUN.fileId);
    expect(readHtmlRun(url.split("/").at(-1)!)).toEqual(RUN);
  });

  it("gives none without a second domain and none for a token", async () => {
    expect(
      await startHtmlRun({ ...actor, tokenId: "t" }, RUN.fileId),
    ).toBeNull();
    vi.stubEnv("HTML_PREVIEW_URL", "");
    expect(await startHtmlRun(actor, RUN.fileId)).toBeNull();
    expect(getDownload).not.toHaveBeenCalled();
  });

  it("gives none for what the account does not see, what is not released and what is no HTML", async () => {
    for (const answer of [{ status: "not_found" }, { status: "blocked" }]) {
      getDownload.mockResolvedValue(answer);
      expect(await startHtmlRun(actor, RUN.fileId)).toBeNull();
    }
    for (const more of [
      { scanStatus: "pending" },
      { name: "logo.svg" },
      { contentType: "image/png" },
    ]) {
      found(more);
      expect(await startHtmlRun(actor, RUN.fileId)).toBeNull();
    }
  });
});

describe("the file of a run", () => {
  it("is read with the rights the account has now", async () => {
    expect(await openHtmlRun(RUN)).toEqual(file);
    expect(isAccountOpen).toHaveBeenCalledWith(RUN.accountId);
    expect(getDownload).toHaveBeenCalledWith(
      { accountId: RUN.accountId },
      RUN.fileId,
    );
  });

  it("is gone with the account, the right, the release or the version", async () => {
    for (const answer of [{ status: "not_found" }, { status: "blocked" }]) {
      getDownload.mockResolvedValue(answer);
      expect(await openHtmlRun(RUN)).toBeNull();
    }
    for (const more of [
      { version: 4 },
      { scanStatus: "pending" },
      { name: "a.txt" },
    ]) {
      found(more);
      expect(await openHtmlRun(RUN)).toBeNull();
    }
    found();
    getDownload.mockClear();
    isAccountOpen.mockResolvedValue(false);
    expect(await openHtmlRun(RUN)).toBeNull();
    expect(getDownload).not.toHaveBeenCalled();
  });
});
