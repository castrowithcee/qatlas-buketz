import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageLimitError } from "@/lib/db/storage-limit";
import type { SymbolState } from "@/lib/symbols/rules";
import { saveSymbolAction, type SeenSymbol } from "./symbol-actions";

const symbols = vi.hoisted(() => ({
  getSymbol: vi.fn(),
  changeSymbol: vi.fn(),
  setSymbolImage: vi.fn(),
  removeSymbolImage: vi.fn(),
}));
const session = vi.hoisted(() => ({ actor: {} as object | null }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async () => session.actor,
}));
vi.mock("@/lib/symbols", () => symbols);

const target = {
  kind: "page" as const,
  id: "00000000-0000-4000-8000-000000000001",
};
const state = (more: Partial<SymbolState> = {}): SymbolState => ({
  ...target,
  icon: null,
  color: null,
  showsImage: false,
  image: null,
  pendingImage: null,
  version: 1,
  ...more,
});
const seen: SeenSymbol = {
  icon: null,
  color: null,
  showsImage: false,
  imageId: null,
  isWaiting: false,
};
const withImage = () => {
  const form = new FormData();
  form.set("image", new Blob(["b"], { type: "image/png" }), "symbol");
  return form;
};

beforeEach(() => {
  vi.resetAllMocks();
  session.actor = {};
  symbols.getSymbol.mockResolvedValue(state());
});

describe("storing the choice for a symbol", () => {
  it("stores a new image before the icon that hides it", async () => {
    symbols.setSymbolImage.mockResolvedValue({
      status: "changed",
      symbol: state({ version: 2 }),
    });
    symbols.changeSymbol.mockResolvedValue({
      status: "changed",
      symbol: state({ version: 3 }),
    });
    const change = { icon: "wine", showsImage: false };
    expect(
      await saveSymbolAction(target, seen, change, withImage()),
    ).toMatchObject({ status: "saved", symbol: { version: 3 } });
    expect(symbols.setSymbolImage.mock.lastCall![2].version).toBe(1);
    expect(symbols.changeSymbol.mock.lastCall![2]).toEqual({
      version: 2,
      ...change,
    });
  });

  it("says why when the workspace takes no more images", async () => {
    symbols.setSymbolImage.mockRejectedValue(new StorageLimitError());
    expect(await saveSymbolAction(target, seen, {}, withImage())).toMatchObject(
      {
        status: "refused",
        message: expect.stringContaining("Speichergrenze"),
      },
    );
  });

  it("does not replace what somebody else chose meanwhile", async () => {
    symbols.getSymbol.mockResolvedValue(state({ color: "#dc4a4a" }));
    expect(
      await saveSymbolAction(target, seen, { icon: "wine" }, new FormData()),
    ).toMatchObject({ status: "refused", symbol: { color: "#dc4a4a" } });
    expect(symbols.changeSymbol).not.toHaveBeenCalled();
  });

  it("goes on when only the own image was released meanwhile", async () => {
    symbols.changeSymbol
      .mockResolvedValueOnce({ status: "version_conflict" })
      .mockResolvedValueOnce({ status: "changed", symbol: state() });
    symbols.getSymbol
      .mockResolvedValueOnce(state({ pendingImage: { state: "pending" } }))
      .mockResolvedValueOnce(
        state({
          version: 2,
          showsImage: true,
          image: { id: "i", contentType: "image/png", size: 1 },
        }),
      );
    expect(
      await saveSymbolAction(
        target,
        { ...seen, isWaiting: true },
        { color: "#dc4a4a" },
        new FormData(),
      ),
    ).toMatchObject({ status: "saved" });
    expect(symbols.changeSymbol.mock.lastCall![2].version).toBe(2);
  });

  it("stores nothing without a session, the right or a valid object", async () => {
    const send = (at: object = target) =>
      saveSymbolAction(at as never, seen, { icon: "wine" }, new FormData());
    symbols.changeSymbol.mockResolvedValue({ status: "forbidden" });
    expect(await send()).toMatchObject({
      status: "refused",
      message: expect.stringContaining("Berechtigung"),
    });
    expect(await send({ kind: "task", id: target.id })).toMatchObject({
      status: "refused",
    });
    symbols.getSymbol.mockResolvedValue(null);
    expect(await send()).toMatchObject({ status: "refused" });
    session.actor = null;
    expect(await send()).toMatchObject({ status: "refused" });
    expect(symbols.changeSymbol).toHaveBeenCalledTimes(1);
  });
});
