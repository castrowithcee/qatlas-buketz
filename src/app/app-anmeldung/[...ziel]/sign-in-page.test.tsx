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
import { isProofAlwaysAsked } from "@/lib/auth/sign-in-protection";
import { createBotCheck } from "@/lib/bot-protection/check";
import AppSignInPage, { generateMetadata } from "./page";

vi.mock("@/lib/apps", () => ({ readAppSignIn: vi.fn() }));
vi.mock("@/lib/db", () => ({
  withPublicPool: (work: () => unknown) => work(),
}));
vi.mock("@/lib/auth/sign-in-protection", () => ({
  isProofAlwaysAsked: vi.fn(),
}));
vi.mock("@/lib/bot-protection/check", () => ({ createBotCheck: vi.fn() }));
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
/** The proof against bots. How the browser gets it is not up to the sign-in. */
const get = vi.fn<() => Promise<string>>();
const drop = vi.fn();

beforeEach(() => {
  vi.mocked(readAppSignIn).mockReset().mockResolvedValue(null);
  vi.mocked(isProofAlwaysAsked).mockReset().mockResolvedValue(false);
  get.mockReset();
  drop.mockReset();
  vi.mocked(createBotCheck)
    .mockReset()
    .mockReturnValue({
      ...{ get, drop },
      room: {
        ...{ place: vi.fn(), skip: vi.fn() },
        ...{ subscribe: () => () => {}, isAsking: () => false },
      },
    });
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
    expect(html).toContain("Anmeldung über Qatlas One");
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
    for (const kept of ["Anmeldung über Qatlas One", "Passwort", "Frag Jana"]) {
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

  describe("with the protection against bots", () => {
    const OK = null;
    const ASKED = { status: 403, code: "BOT_PROOF_REQUIRED" };
    const WRONG = { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" };
    const email = vi.mocked(authClient.signIn.email);
    /** What the server answers, one after another. */
    const answers = (...errors: (object | null)[]) => {
      email.mockReset();
      for (const error of errors) {
        email.mockResolvedValueOnce({
          ...(error ? { data: null, error } : { data: {}, error }),
        } as never);
      }
    };
    /** The proofs that went along. */
    const sent = () =>
      email.mock.calls.map(
        ([body]) => (body as { botProof?: string }).botProof ?? null,
      );
    const problem = () => screen.queryByRole("alert")?.textContent ?? null;
    beforeEach(() => {
      let count = 0;
      get.mockImplementation(async () => `p${(count += 1)}`);
    });

    it("gets a proof only when it is asked to", async () => {
      answers(ASKED, OK);
      await show("lager");
      expect(get).not.toHaveBeenCalled();
      expect(createBotCheck).toHaveBeenCalledWith("/anmelden/schutz?app=lager");
      await signIn();
      const entered = {
        ...{ email: "gast@example.test", password: "geheim", app: "lager" },
      };
      expect(email.mock.calls).toEqual([
        [entered],
        [{ ...entered, botProof: "p1" }],
      ]);
      expect(assign).toHaveBeenCalledExactlyOnceWith("/a/lager");
    });

    it("goes on after a wrong password, each time with a new proof", async () => {
      answers(ASKED, WRONG, WRONG, OK);
      await show("lager");
      await signIn();
      expect(problem()).toContain("Prüfe deine Eingaben");
      // The next one is on its way already.
      expect(get).toHaveBeenCalledTimes(2);
      await signIn();
      await signIn();
      expect(sent()).toEqual([null, "p1", "p3", "p5"]);
      expect(drop).toHaveBeenCalledTimes(3);
      expect(problem()).toBeNull();
      expect(assign).toHaveBeenCalledOnce();
    });

    it("has one ready where it is always asked for, and a new one when that is over", async () => {
      vi.mocked(isProofAlwaysAsked).mockResolvedValue(true);
      get.mockReset().mockResolvedValue("ready");
      answers(ASKED, OK);
      await act(async () => void (await show("lager")));
      expect(get).toHaveBeenCalledOnce();
      expect(email).not.toHaveBeenCalled();
      await signIn();
      expect(sent()).toEqual(["ready", "ready"]);
      expect(drop).toHaveBeenCalledTimes(2);
      expect(assign).toHaveBeenCalledOnce();
    });

    it("does not blame what was entered when there is no proof", async () => {
      answers(ASKED, ASKED, ASKED, OK);
      get.mockRejectedValueOnce(new Error("offline"));
      await show("lager");
      await signIn();
      expect(problem()).toContain("Schutz vor Bots");
      expect(problem()).toContain("Versuche es noch einmal");
      expect(problem()).not.toContain("Prüfe deine Eingaben");
      await signIn();
      // Nor when the server does not take it, twice.
      expect(problem()).toContain("Schutz vor Bots");
      await signIn();
      expect(problem()).toBeNull();
      expect(assign).toHaveBeenCalledOnce();
    });

    it("says that there is something to wait for", async () => {
      vi.useFakeTimers();
      try {
        answers(ASKED, OK);
        const { promise, resolve } = Promise.withResolvers<string>();
        get.mockReturnValue(promise);
        await show("lager");
        await signIn();
        expect(screen.queryByText(/Einen Moment/)).toBeNull();
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        expect(screen.getByText(/Einen Moment/).getAttribute("role")).toBe(
          "status",
        );
        await act(async () => resolve("p"));
        expect(assign).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });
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
