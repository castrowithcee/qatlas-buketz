// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAppSignIn } from "@/lib/apps";
import { authClient } from "@/lib/auth/client";
import { proveWithoutTurnstile } from "@/lib/bot-protection/prove";
import AppSignInPage, { generateMetadata } from "./page";

vi.mock("@/lib/apps", () => ({ readAppSignIn: vi.fn() }));
vi.mock("@/lib/bot-protection/prove", () => ({
  proveWithoutTurnstile: vi.fn(),
}));
vi.mock("@/lib/auth/client", () => ({
  authClient: {
    signIn: { email: vi.fn() },
    twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() },
  },
}));

const PAGE = "a1b2c3d4e5f6";
const look = {
  ...{ name: "Lager", icon: "warehouse", color: "#2e7d4f" },
  page: null,
};
const props = (...ziel: string[]) => ({ params: Promise.resolve({ ziel }) });
const show = async (...ziel: string[]) =>
  render((await AppSignInPage(props(...ziel))) as ReactElement).container
    .innerHTML;
const assign = vi.fn();

beforeEach(() => {
  vi.mocked(readAppSignIn).mockReset().mockResolvedValue(null);
  assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function signIn() {
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  enter("E-Mail", "gast@example.test");
  enter("Passwort", "geheim");
  await act(async () => {
    fireEvent.submit(
      screen.getByRole("button", { name: "Anmelden" }).closest("form")!,
    );
  });
}

describe("the sign-in of an app", () => {
  it("shows name, icon and color and nothing more", async () => {
    vi.mocked(readAppSignIn).mockResolvedValue(look);
    const html = await show("lager");
    expect(
      screen.getByRole("heading", { level: 1, name: "Lager" }),
    ).toBeTruthy();
    expect(html).toContain("#warehouse");
    expect(html).toContain("Anmeldung über Buketz");
    expect(await generateMetadata(props("lager"))).toMatchObject({
      title: "Lager",
      robots: { index: false },
      manifest: null,
      appleWebApp: { title: "Lager" },
    });
  });

  it("shows what was set around the inputs, which stay the same", async () => {
    vi.mocked(readAppSignIn).mockResolvedValue({
      ...look,
      page: {
        ...{ layout: "left", background: { kind: "file" } },
        ...{ showsSymbol: false, heading: "Willkommen", note: "Frag Jana" },
      },
    });
    const html = await show("lager");
    expect(
      screen.getByRole("heading", { level: 1, name: "Willkommen" }),
    ).toBeTruthy();
    expect(html).not.toContain("#warehouse");
    expect(html).toContain('src="/a/lager/anmeldebild"');
    expect(html).toContain('data-sign-in-layout="left"');
    for (const kept of ["Anmeldung über Buketz", "Passwort", "Frag Jana"]) {
      expect(html).toContain(kept);
    }
  });

  it("is the same for every address without a look", async () => {
    const plain = async (address: string) => {
      const html = await show(address);
      cleanup();
      return html.replaceAll(address, "…");
    };
    const first = await plain("lager");
    expect(first).toContain("Anmelden");
    expect(first).not.toContain("manifest");
    expect(await plain("gibt-es-nicht")).toBe(first);
    expect(await plain("0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10")).toBe(first);
    expect(await generateMetadata(props("lager"))).toEqual(
      await generateMetadata(props("gibt-es-nicht")),
    );
  });

  it("leads back to the page of the app, also after the second factor", async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: { twoFactorRedirect: true },
      error: null,
    } as never);
    vi.mocked(authClient.twoFactor.verifyTotp).mockResolvedValue({
      data: {},
      error: null,
    } as never);
    vi.mocked(readAppSignIn).mockResolvedValue({
      ...look,
      page: {
        ...{ layout: "right", background: { kind: "scene", name: "dawn" } },
        ...{ showsSymbol: true, heading: "Willkommen" },
      },
    });
    await show("Lager", PAGE);
    expect(
      screen
        .getByRole("link", { name: "Passwort vergessen?" })
        .getAttribute("href"),
    ).toBe("/passwort-vergessen?app=lager");
    await signIn();
    expect(assign).not.toHaveBeenCalled();
    const code = screen.getByLabelText("Code aus der Authenticator-App");
    expect(screen.getByRole("heading", { name: "Willkommen" })).toBeTruthy();
    fireEvent.change(code, { target: { value: "123456" } });
    await act(async () => void fireEvent.submit(code.closest("form")!));
    expect(assign).toHaveBeenCalledExactlyOnceWith(`/a/lager/${PAGE}`);
  });

  it("solves the challenge against bots only when it is asked to", async () => {
    const answer = (code: string | null) =>
      ({
        ...(code ? { data: null, error: { status: 403, code } } : { data: {} }),
      }) as never;
    const email = vi.mocked(authClient.signIn.email);
    email.mockReset().mockResolvedValueOnce(answer("BOT_PROOF_REQUIRED"));
    email.mockResolvedValueOnce(answer(null));
    vi.mocked(proveWithoutTurnstile).mockResolvedValue("p");
    await show("lager");
    await signIn();
    const entered = {
      ...{ email: "gast@example.test", password: "geheim", app: "lager" },
    };
    expect(email.mock.calls).toEqual([
      [entered],
      [{ ...entered, botProof: "p" }],
    ]);
    expect(proveWithoutTurnstile).toHaveBeenCalledExactlyOnceWith(
      "/anmelden/schutz?app=lager",
    );
    expect(assign).toHaveBeenCalledExactlyOnceWith("/a/lager");
  });

  it("never leads to another address", async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: {},
      error: null,
    } as never);
    for (const [ziel, to] of [
      [["//evil.test"], "/"],
      [["\\evil.test"], "/"],
      [["%2F%2Fevil.test"], "/"],
      [["%5C%5Cevil.test"], "/"],
      [["javascript:alert(1)"], "/"],
      [["https://evil.test"], "/"],
      [[".."], "/"],
      [["lager", "//evil.test"], "/a/lager"],
      [["lager", ".."], "/a/lager"],
      [["lager", "%2e%2e%2f%2fevil.test"], "/a/lager"],
    ] as const) {
      await show(...ziel);
      await signIn();
      expect(assign, ziel.join()).toHaveBeenLastCalledWith(to);
      cleanup();
    }
  });
});
