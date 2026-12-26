import type { Document } from "@hocuspocus/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { accountActor } from "@/lib/auth/actor";
import { PageCopy } from "@/lib/pages/collab/copy";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { DOCUMENTS } from "./documents";
import { OpenPage } from "./open-page";
import { TakenOff } from "./taken-off";

/**
 * What the service gets of a page for whoever has only a share of it. The database is a stand-in that
 * answers the queries of these operations: it shows the page to a guest only while the setting for
 * shared pages is on, and what the guest sees by itself only while it is off.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const PAGE = uuid(1);
const PLACE = uuid(2);
const WORKSPACE = uuid(3);
const [SHOWN, HIDDEN, OWN] = [uuid(4), uuid(5), uuid(6)];
const OTHER_SHARED = uuid(7);
const [member, reader, guest, stranger] = [
  uuid(8),
  uuid(9),
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
];

const db = vi.hoisted(() => ({
  shares: {} as Record<string, "edit" | "view">,
  state: new Uint8Array() as Uint8Array,
  changes: [] as Uint8Array[],
  writers: [] as unknown[],
  isLocked: false,
  /** Accounts that a restriction keeps from writing. */
  excluded: [] as string[],
}));

type Row = Record<string, unknown>;
class Client {
  private isShared = false;
  constructor(private readonly account: string) {}

  /** Whether the policies show the page now, and whether it may be changed. */
  private get right() {
    const inPlace = { [member]: "edit", [reader]: "view" }[this.account];
    const shared = this.isShared ? db.shares[this.account] : undefined;
    return inPlace === "edit" ? inPlace : (shared ?? inPlace);
  }

  async query(text: string, values: unknown[] = []) {
    const rows = this.answer(text.replace(/\s+/g, " ").trim(), values);
    return { rows, rowCount: rows.length };
  }

  private answer(sql: string, values: unknown[]): Row[] {
    const page = { workspaceId: WORKSPACE, placeId: PLACE };
    const seen = (row: Row) => (this.right ? [row] : []);
    if (sql.startsWith("SELECT set_config")) {
      expect(values[0]).toBe("buketz.shared_pages");
      this.isShared = values[1] === "on";
      return [];
    }
    if (sql.includes("FOR SHARE") || sql.includes("app.hold_files")) {
      return [];
    }
    if (sql.includes("pl.kind FROM page p JOIN place pl")) {
      return seen({ ...page, kind: "teamspace" });
    }
    if (sql.includes("app.has_place_permission")) {
      return [{ allowed: this.account === member }];
    }
    if (sql.includes('AS "canEdit" FROM page p WHERE p.id = $1')) {
      const share = this.isShared ? db.shares[this.account] : undefined;
      return share ? [{ ...page, canEdit: share === "edit" }] : [];
    }
    const mayChange = !db.excluded.includes(this.account);
    if (sql.startsWith("SELECT app.may_change_page(id)")) {
      return seen({ mayChange, isLocked: db.isLocked });
    }
    if (sql.startsWith("SELECT s.format, p.protection = 'locked'")) {
      return seen({ format: 1, isLocked: db.isLocked || !mayChange });
    }
    if (sql.includes("FROM page_head WHERE page_id = $1 FOR UPDATE")) {
      const { length: revision } = db.changes;
      return [{ id: PAGE, revision, stateRevision: 0 }];
    }
    if (sql.startsWith("SELECT h.revision AS current")) {
      const updates = db.changes.slice(Number(values[1]));
      return seen({ current: db.changes.length, updates });
    }
    if (sql.startsWith("SELECT p.id, p.place_id")) {
      return seen({
        id: PAGE,
        placeId: PLACE,
        current: db.changes.length,
        revision: db.changes.length,
        isBase: true,
        markdown: null,
        stateRevision: 0,
        format: 1,
        state: db.state,
        updates: db.changes,
      });
    }
    if (sql.startsWith("SELECT p.id FROM page p WHERE p.id = ANY")) {
      expect(this.isShared).toBe(true);
      return (values[0] as string[])
        .filter((id) => id === OTHER_SHARED)
        .map((id) => ({ id }));
    }
    if (sql.startsWith("SELECT f.id, f.name AS title")) {
      // With the setting on the policies would show what the page shows, and more pages.
      expect(this.isShared).toBe(false);
      const known = this.account === member ? [SHOWN, HIDDEN, OWN] : [OWN];
      return (values[0] as string[])
        .filter((id) => known.includes(id))
        .map((id) => ({ id, title: "Datei" }));
    }
    if (sql.startsWith("INSERT INTO page_change")) {
      expect(this.right).toBe("edit");
      db.changes.push(values[1] as Uint8Array);
      db.writers.push(values[3]);
      return [];
    }
    if (sql.startsWith("SELECT h.revision, (SELECT count(*)")) {
      return [{ revision: db.changes.length, isDue: false }];
    }
    if (
      /^(UPDATE page_head|INSERT INTO job|SELECT p\.id, p\.title|SELECT t\.id, t\.title|SELECT id, name AS title FROM auth_user|SELECT id, name AS title, .* FROM base WHERE|SELECT id FROM purged)/.test(
        sql,
      )
    ) {
      return [];
    }
    throw new Error(`Not known here: ${sql}`);
  }
}
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  withActingAccount: (
    { accountId }: { accountId: string },
    fn: (client: Client) => unknown,
  ) => fn(new Client(accountId)),
}));

const { checkAccess, read, readChanges, store } = DOCUMENTS.page;
const image = (file: string) => ({
  type: "image",
  attrs: { id: "aaaaaaaaaaaa", file },
});
beforeEach(() => {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes([image(SHOWN)]));
  db.state = Y.encodeStateAsUpdate(doc);
  db.changes = [];
  db.writers = [];
  db.shares = { [guest]: "edit" };
  db.isLocked = false;
  db.excluded = [];
});

/** Opens the page as the account and changes it. */
async function change(
  account: string,
  work: (fragment: Y.XmlFragment) => void,
) {
  const actor = accountActor(account);
  const { revision, updates } = (await read(actor, PAGE))!;
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  const copy = new PageCopy(Y.encodeStateAsUpdate(doc), 1);
  const before = Y.encodeStateVector(doc);
  work(doc.getXmlFragment(FRAGMENT));
  const update = Y.encodeStateAsUpdate(doc, before);
  return store(actor, PAGE, copy, revision, [update]);
}
const add =
  (...nodes: object[]) =>
  (fragment: Y.XmlFragment) =>
    fragment.push(createTypes(nodes as never));
const reference = (kind: string, target: string) => ({
  type: "paragraph",
  content: [{ type: "reference", attrs: { kind, target } }],
});

describe("a page that somebody has through a share alone", () => {
  it("is open to whoever may edit it, and to nobody who only reads it so", async () => {
    const all = async (account: string) => {
      const actor = accountActor(account);
      const changes = await readChanges(actor, PAGE, 0);
      return [
        await checkAccess(actor, PAGE),
        (await read(actor, PAGE)) !== null,
        changes !== null,
      ];
    };
    expect(await all(guest)).toEqual(["edit", true, true]);
    expect(await all(member)).toEqual(["edit", true, true]);
    expect(await all(reader)).toEqual(["view", true, true]);
    expect(await all(stranger)).toEqual([null, false, false]);

    db.shares = { [guest]: "view", [reader]: "edit" };
    expect(await all(guest)).toEqual([null, false, false]);
    // Who reads in the place edits with the share.
    expect(await all(reader)).toEqual(["edit", true, true]);
  });

  it("is only read by everybody while it is locked, and stores nothing", async () => {
    db.isLocked = true;
    for (const account of [guest, member]) {
      const actor = accountActor(account);
      expect(await checkAccess(actor, PAGE)).toBe("view");
      expect(await read(actor, PAGE)).not.toBeNull();
      expect(await change(account, add({ type: "divider" }))).toEqual({
        status: "locked",
      });
    }
    expect(await checkAccess(accountActor(stranger), PAGE)).toBeNull();
    expect(db.changes).toEqual([]);
  });

  it("is only read by whoever is not on its list, in its place as through a share", async () => {
    db.excluded = [guest, member];
    db.isLocked = true;
    for (const account of [guest, member]) {
      const actor = accountActor(account);
      expect(await checkAccess(actor, PAGE)).toBe("view");
      expect(await change(account, add({ type: "divider" }))).toEqual({
        status: "restricted",
      });
    }
    db.isLocked = false;
    db.excluded = [member];
    expect(await checkAccess(accountActor(guest), PAGE)).toBe("edit");
    expect(await change(guest, add({ type: "divider" }))).toMatchObject({
      status: "stored",
    });
    expect(await change(member, add({ type: "divider" }))).toEqual({
      status: "restricted",
    });
    expect(db.writers).toEqual([guest]);
  });

  it("takes a change in the name of its author", async () => {
    const text = add({
      type: "paragraph",
      content: [{ type: "text", text: "Von außen" }],
    });
    expect(await change(guest, text)).toMatchObject({
      status: "stored",
      revision: 1,
    });
    expect(db.writers).toEqual([guest]);
    const actor = accountActor(guest);
    const { updates } = (await read(actor, PAGE))!;
    db.shares = { [guest]: "view" };
    const copy = new PageCopy(Y.mergeUpdates(updates), 1);
    expect(await store(actor, PAGE, copy, 1, [db.changes[0]!])).toEqual({
      status: "not_found",
    });
  });

  it("takes no file that its author does not see without it", async () => {
    const hidden = add({ type: "file", attrs: { file: HIDDEN } });
    expect(await change(guest, hidden)).toEqual({
      status: "unknown_target",
      target: { kind: "file", id: HIDDEN },
    });
    expect(await change(guest, add(reference("file", HIDDEN)))).toMatchObject({
      status: "unknown_target",
    });
    for (const [kind, id] of [
      ["page", HIDDEN],
      ["task", HIDDEN],
    ] as const) {
      expect(await change(guest, add(reference(kind, id)))).toMatchObject({
        status: "unknown_target",
      });
    }
    const mention = { type: "mention", attrs: { account: member } };
    const base = { type: "base", attrs: { base: HIDDEN } };
    for (const node of [{ type: "paragraph", content: [mention] }, base]) {
      expect(await change(guest, add(node))).toMatchObject({
        status: "unknown_target",
      });
    }
    expect(db.changes).toEqual([]);

    expect(
      await change(guest, add({ type: "file", attrs: { file: OWN } })),
    ).toMatchObject({ status: "stored" });
    expect(
      await change(guest, add(reference("page", OTHER_SHARED))),
    ).toMatchObject({ status: "stored" });
    // A member sees all files of the place.
    expect(await change(member, hidden)).toMatchObject({ status: "stored" });
  });

  it("does not take back what was taken off it", async () => {
    // It is there, so once more is nothing new.
    expect(
      await change(guest, add({ type: "file", attrs: { file: SHOWN } })),
    ).toMatchObject({ status: "stored" });
    const actor = accountActor(guest);
    const { updates } = (await read(actor, PAGE))!;
    const copy = new PageCopy(Y.mergeUpdates(updates), 1);
    const doc = new Y.Doc();
    for (const update of updates) Y.applyUpdate(doc, update);

    const clear = (fragment: Y.XmlFragment) =>
      fragment.delete(0, fragment.length);
    expect(await change(member, clear)).toMatchObject({ status: "stored" });
    // Written while the page still showed it.
    const before = Y.encodeStateVector(doc);
    add({ type: "file", attrs: { file: SHOWN } })(doc.getXmlFragment(FRAGMENT));
    const late = Y.encodeStateAsUpdate(doc, before);
    expect(await store(actor, PAGE, copy, 1, [late])).toMatchObject({
      status: "unknown_target",
    });
    expect(
      await change(guest, add({ type: "file", attrs: { file: SHOWN } })),
    ).toMatchObject({ status: "unknown_target" });
  });
});

describe("what a connection took off the page itself", () => {
  const showsFile = (file: string) => ({ type: "file", attrs: { file } });
  /** The page as the service has it open, with browsers that follow it. */
  async function openPage() {
    const document = new Y.Doc();
    const connections: object[] = [];
    Object.assign(document, { getConnections: () => connections });
    const page = new OpenPage(
      document as unknown as Document,
      { kind: "page", id: PAGE, name: PAGE },
      (await read(accountActor(guest), PAGE))!,
      () => {},
    );
    return Object.assign(page, {
      connect(account: string, connection: string) {
        const actor = accountActor(account);
        const peer = { who: actor.accountId, reader: actor };
        connections.push({ context: { peer } });
        const doc = new Y.Doc();
        const follow = () =>
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(document), "service");
        follow();
        const fragment = doc.getXmlFragment(FRAGMENT);
        const undo = new Y.UndoManager(fragment, { captureTimeout: 0 });
        /** Changes it, sends that and answers what became of it. */
        const edit = async (
          work: (fragment: Y.XmlFragment) => void,
          isUpToDate = true,
        ) => {
          if (isUpToDate) follow();
          const updates: Uint8Array[] = [];
          const keep = (update: Uint8Array) => updates.push(update);
          doc.on("update", keep);
          doc.transact(() => work(fragment));
          doc.off("update", keep);
          return page.store(actor, connection, () => updates);
        };
        return {
          fragment,
          edit,
          undo: () => edit(() => undo.undo()),
          clear: () => edit((it) => it.delete(0, it.length)),
        };
      },
    });
  }
  const shows = (page: OpenPage) =>
    page.document.getXmlFragment(FRAGMENT).toString().includes(SHOWN);

  it("comes back with undo, as often as it likes", async () => {
    const page = await openPage();
    const browser = page.connect(guest, "one");
    for (let n = 0; n < 3; n++) {
      expect(await browser.clear()).toBe("stored");
      expect(shows(page)).toBe(false);
      expect(await browser.undo()).toBe("stored");
      expect(shows(page)).toBe(true);
    }
  });

  it("can be cut and pasted, also as a reference and while others write", async () => {
    const page = await openPage();
    const browser = page.connect(guest, "one");
    const other = page.connect(member, "two");
    expect(await browser.clear()).toBe("stored");
    const text = { type: "paragraph", content: [{ type: "text", text: "x" }] };
    expect(await other.edit(add(text))).toBe("stored");
    // An agent writes past the service.
    await change(member, add(text));
    expect(await browser.edit(add(reference("file", SHOWN)))).toBe("stored");
    expect(shows(page)).toBe(true);
  });

  it("opens nothing else, and nothing to another connection", async () => {
    const page = await openPage();
    const browser = page.connect(guest, "one");
    expect(await browser.clear()).toBe("stored");
    expect(await browser.edit(add(showsFile(HIDDEN)))).toBe("unknown_target");
    // The same account after it came back.
    const again = page.connect(guest, "two");
    expect(await again.edit(add(showsFile(SHOWN)))).toBe("unknown_target");
    // Nor is a file its own that the page never showed.
    const both = page.connect(guest, "three");
    expect(
      await both.edit((it) => {
        add(showsFile(HIDDEN))(it);
        it.delete(it.length - 1, 1);
      }),
    ).toBe("stored");
    expect(await both.edit(add(showsFile(HIDDEN)))).toBe("unknown_target");
  });

  it("stays closed when others took it off", async () => {
    const page = await openPage();
    const browser = page.connect(guest, "one");
    expect(await page.connect(member, "two").clear()).toBe("stored");
    // It deletes it as well before it hears of that.
    const late = await browser.edit((it) => it.delete(0, it.length), false);
    expect(late).toBe("stored");
    expect(await browser.edit(add(showsFile(SHOWN)))).toBe("unknown_target");
  });

  it.each(["over the service", "past it", "past it, seen before the paste"])(
    "is closed again once a member put it back and took it off, %s",
    async (way) => {
      const page = await openPage();
      const browser = page.connect(guest, "one");
      expect(await browser.clear()).toBe("stored");
      const other = page.connect(member, "two");
      const clear = (it: Y.XmlFragment) => it.delete(0, it.length);
      if (way === "over the service") {
        expect(await other.edit(add(showsFile(SHOWN)))).toBe("stored");
        expect(await other.clear()).toBe("stored");
      } else {
        await change(member, add(showsFile(SHOWN)));
        await change(member, clear);
        if (way !== "past it") await page.catchUp();
      }
      expect(shows(page)).toBe(false);
      expect(await browser.edit(add(showsFile(SHOWN)))).toBe("unknown_target");
    },
  );

  it("is kept for a limited number of objects", async () => {
    const files = Array.from(
      { length: 201 },
      (_, n) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    );
    const taken = new TakenOff();
    const targets = files.map((id) => ({ kind: "file" as const, id }));
    taken.add("one", targets);
    expect(taken.by("one")).toEqual(targets.slice(1));
    expect(taken.by("two")).toEqual([]);
  });
});
