import { beforeEach, expect, it, vi } from "vitest";
import {
  findApp,
  openApp,
  openPublicApp,
  readAppSignIn,
  type OpenApp,
  type PublicApp,
} from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { GET as getManifest } from "./manifest.webmanifest/route";
import { GET as getIcon } from "./symbol/[art]/route";

vi.mock("@/lib/apps", () => ({
  findApp: vi.fn(),
  openApp: vi.fn(),
  openPublicApp: vi.fn(),
  readAppSignIn: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/app/_ui/apps/look-icon", () => ({
  lookIcon: async (look: { name: string } | null, icon: string) =>
    new TextEncoder().encode(`${look?.name ?? "Qatlas One"} ${icon}`),
}));

const look = { name: "Lager", icon: "warehouse", color: "#2e7d4f" };
const request = new Request("http://app.test/");
const manifest = async (adresse: string) =>
  (await getManifest(request, { params: Promise.resolve({ adresse }) })).json();
const icon = async (adresse: string, art: string) => {
  const answer = await getIcon(request, {
    params: Promise.resolve({ adresse, art }),
  });
  return [answer.status, await answer.text()];
};
const signIn = (address: string | null) => {
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(findApp).mockResolvedValue(address ? { id: "1", address } : null);
  vi.mocked(openApp).mockResolvedValue({ ...look, id: "1" } as OpenApp);
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue(null);
  vi.mocked(readAppSignIn).mockResolvedValue(null);
  vi.mocked(openPublicApp).mockResolvedValue(null);
});

it("makes the app one of its own for whoever may open it, at the address it has now", async () => {
  signIn("lager");
  const found = await manifest("frueher");
  expect(found).toMatchObject({
    name: "Lager",
    short_name: "Lager",
    start_url: "/a/lager",
    scope: "/a/lager",
    display: "standalone",
    theme_color: "#2e7d4f",
  });
  expect(found.icons.map(({ src }: { src: string }) => src)).toEqual([
    "/a/lager/symbol/192",
    "/a/lager/symbol/512",
    "/a/lager/symbol/maskable",
  ]);
  expect(await icon("frueher", "180")).toEqual([200, "Lager 180"]);
  expect(readAppSignIn).not.toHaveBeenCalled();
});

it("tells a stranger what the sign-in shows, and not that the address is a former one", async () => {
  vi.mocked(readAppSignIn).mockResolvedValue({ ...look, page: null });
  expect(await manifest("frueher")).toMatchObject({
    name: "Lager",
    start_url: "/a/frueher",
  });
  expect(await icon("frueher", "512")).toEqual([200, "Lager 512"]);
  expect(findApp).not.toHaveBeenCalled();
});

it("is itself for everybody while it is public, also when its sign-in says nothing", async () => {
  vi.mocked(openPublicApp).mockResolvedValue({
    ...{ ...look, id: "1", address: "lager" },
  } as PublicApp);
  expect(await manifest("frueher")).toMatchObject({
    ...{ name: "Lager", start_url: "/a/lager" },
  });
});

it("is Qatlas One for everybody else, the same for every address", async () => {
  const neutral = await manifest("lager");
  expect(neutral).toMatchObject({ name: "Qatlas One", start_url: "/" });
  expect(await manifest("gibt-es-nicht")).toEqual(neutral);
  expect(await manifest("//evil.test")).toEqual(neutral);
  expect(await icon("lager", "192")).toEqual([200, "Qatlas One 192"]);
  expect(await icon("//evil.test", "192")).toEqual([200, "Qatlas One 192"]);
  // With an account, but not for this app.
  signIn(null);
  expect(await manifest("lager")).toEqual(neutral);
  expect(openApp).not.toHaveBeenCalled();
  expect(await icon("lager", "20000")).toEqual([404, ""]);
});
