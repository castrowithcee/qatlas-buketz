import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  loadAppEditorAction,
  saveAppDraftAction,
} from "@/app/_ui/app-editor/actions";
import {
  createBaseApp,
  giveAppAccess,
  openApp,
  publishBaseApp,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { changeBase, createBase, deleteBaseField, getBase } from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { got, type Table } from "./bases-papierkorb-daten";
import { addField, newTable } from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  as,
  ids,
  role,
  setUp,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";

// What the editor of an app loads and stores, as its Server Actions do it with the session of whoever asks. The owner
// and the friend manage the base, the admin only sees it, the guest only has the app, the member has nothing and the
// outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));
const session = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => session.headers }));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async (headers: Headers) => {
    const accountId = headers.get("x-account");
    return accountId ? { accountId } : null;
  },
}));

const owner = actor("owner");
const OTHERS = ["admin", "guest", "member", "instance", "outsider"] as const;

let base: string;
let wines: Table;
let app: string;
const page = createBlockId();
const field = { maker: "", grape: "" };

const documentOf = (...blocks: object[]) =>
  ({
    version: 1,
    pages: [
      { id: page, name: "Weine", kind: "list", tableId: wines.id, blocks },
    ],
  }) as AppDocument;
const shown = (fieldId: string, y = 0, id = createBlockId()) => ({
  ...{ id, x: 0, y, w: 4, h: 2, type: "field", fieldId },
});

const sign = (who: Name | null) => {
  session.headers = who ? as(who) : new Headers();
};
const load = (who: Name | null, more: object = {}) => {
  sign(who);
  return loadAppEditorAction({ workspaceId: ws.own, appId: app, ...more });
};
const save = (
  who: Name | null,
  version: number,
  document: AppDocument,
  more: object = {},
) => {
  sign(who);
  return saveAppDraftAction({
    ...{ workspaceId: ws.own, baseId: base, appId: app },
    ...{ version, document, ...more },
  });
};

beforeAll(async () => {
  setUp();
  base = got(await createBase(owner, ws.own, { name: "Keller" }), "created")
    .base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.friend}', ${role("project_manager")}),
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  wines = await newTable(owner, base, "Weine");
  for (const name of ["maker", "grape"] as const) {
    field[name] = (await addField(owner, wines, { name, type: "text" })).id;
  }
  app = got(
    await createBaseApp(owner, base, {
      name: "Lager",
      document: documentOf(shown(field.maker)),
    }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version: 1 }), "published");
  got(
    await giveAppAccess(owner, base, app, {
      holder: { accountId: ids.guest },
      level: "edit",
    }),
    "granted",
  );
}, 120_000);
afterAll(tearDown);

describe("the editor of an app", () => {
  it("stores a draft that the published app shows nothing of", async () => {
    const before = await openApp(owner, app);
    const opened = (await load("owner"))!;
    expect(opened).toMatchObject({
      draft: { version: 1 },
      options: { baseId: base },
      app: { name: "Lager", isPublished: true },
      isArchived: false,
    });
    const document = documentOf(shown(field.maker), shown(field.grape, 2));
    const answer = await save("owner", 1, document);
    expect(answer).toMatchObject({ status: "saved", version: 2 });
    if (answer.status !== "saved") return;
    // What was just added can be drawn with this answer.
    expect(answer.draft.document).toEqual(document);
    expect(answer.draft.pages[0]!.blocks).toHaveLength(2);
    expect(answer.draft.fields[field.grape]).toMatchObject({ type: "text" });
    expect(await openApp(owner, app)).toEqual(before);
  });

  it("tells the other one of two managers who was quicker, and writes nothing over it", async () => {
    const theirs = documentOf(shown(field.grape, 5));
    expect(await save("friend", 2, theirs)).toMatchObject({
      ...{ status: "saved", version: 3 },
    });
    const answer = await save("owner", 2, documentOf());
    expect(answer).toMatchObject({
      status: "conflict",
      draft: {
        version: 3,
        changedBy: { type: "account", account: { id: ids.friend } },
      },
    });
    expect((await load("owner"))!.draft.document).toEqual(theirs);
  });

  it("names what cannot be stored, but takes a gap that is there already", async () => {
    const refused = await save("owner", 3, documentOf(shown(randomUUID())));
    expect(refused).toMatchObject({
      status: "refused",
      gaps: [{ part: "field", reason: "missing" }],
    });
    const lying = documentOf(shown(field.maker), shown(field.grape));
    expect(await save("owner", 3, lying)).toMatchObject({
      status: "refused",
      issues: [{ pageId: page }],
    });
    got(
      await deleteBaseField(owner, base, wines.id, field.grape, 1),
      "deleted",
    );
    const { draft } = (await load("owner"))!;
    expect(draft.gaps).toHaveLength(1);
    const [page0] = draft.document.pages;
    const moved = documentOf({ ...page0!.blocks[0], y: 9 });
    expect(await save("owner", 3, moved)).toMatchObject({
      ...{ status: "saved", version: 4 },
    });
  });
});

describe("whoever does not manage the base", () => {
  it("gets and changes nothing, as with an invented app", async () => {
    for (const name of OTHERS) {
      expect(await load(name), name).toBeNull();
      expect(await save(name, 4, documentOf()), name).toEqual({
        status: "gone",
      });
    }
    const invented = { appId: randomUUID() };
    expect(await load("owner", invented)).toBeNull();
    expect(await save("owner", 4, documentOf(), invented)).toEqual({
      status: "gone",
    });
    expect(await load("owner", { workspaceId: ws.other })).toBeNull();
    expect(await load("owner", { appId: "x" })).toBeNull();
    expect(await load(null)).toBeUndefined();
    expect(await save(null, 4, documentOf())).toEqual({ status: "signed_out" });
    expect((await load("owner"))!.draft.version).toBe(4);
  });

  // Last: an archived base takes no more changes.
  it("and whoever does changes nothing in an archived base either", async () => {
    const { version } = (await getBase(owner, base))!;
    got(await changeBase(owner, base, { version, archived: true }), "changed");
    expect(await save("friend", 4, documentOf())).toEqual({
      status: "archived",
    });
    expect((await load("friend"))!.isArchived).toBe(true);
  });
});
