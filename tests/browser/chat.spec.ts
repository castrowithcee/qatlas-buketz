import type { Page } from "@playwright/test";
import { psql } from "../integration/stack";
import {
  chatOfWorkspace,
  field,
  generalChannel,
  log,
  PHONE,
  say,
  test,
} from "./chat";
import { expect, goTo, hydrated, sql } from "./fixtures";
import { saveMark } from "./save-mark";

test("two people write to each other, at a computer and on a phone", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  await member.signIn();
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const theirs = await phone.newPage();
  const channel = `${chatOfWorkspace(member.workspace.id)}/${generalChannel(member.workspace.id)}`;
  await page.goto(channel);
  await theirs.goto(channel);

  await hydrated(field(page));
  await field(page).fill("Hallo vom Rechner");
  await field(page).press("Enter");
  await expect(log(theirs)).toContainText("Hallo vom Rechner");

  await hydrated(field(theirs));
  await field(theirs).fill("Hallo vom Handy");
  await theirs.getByRole("button", { name: "Senden" }).tap();
  await expect(log(page)).toContainText("Hallo vom Handy");
});

test("shows what is unread on every page and clears it on all devices", async ({
  page,
  context,
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  say(colleague.userId, general, "schon gelesen");
  sql(`SET session_replication_role = replica;
UPDATE app.chat_channel_member SET read_position = 1
 WHERE channel_id = '${general}' AND user_id = '${member.userId}';
SET session_replication_role = origin;`);
  await member.signIn();
  const second = await elsewhere();
  await second.addCookies(await context.cookies());
  const other = await second.newPage();
  await page.goto(member.project.path);
  await other.goto(member.project.path);
  const chat = (on: Page) =>
    on
      .getByRole("group", { name: "Seitenleiste" })
      .getByRole("link", { name: /^Chat/ });
  await expect(chat(page)).toHaveAccessibleName("Chat");

  say(colleague.userId, general, "neu eins");
  say(colleague.userId, general, "neu zwei");
  for (const on of [page, other]) {
    await expect(chat(on)).toHaveAccessibleName(/2 ungelesen/);
  }

  await page.bringToFront();
  await goTo(page, `${chatOfWorkspace(member.workspace.id)}/${general}`);
  const line = log(page)
    .locator("[data-row]")
    .filter({ has: page.getByText("Neu", { exact: true }) });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText("neu eins");
  for (const on of [page, other]) {
    await expect(chat(on)).toHaveAccessibleName("Chat");
  }
});

/** Lets the test cut the change stream of the page and keep new ones from connecting. */
async function breakableStream(page: Page) {
  await page.addInitScript(() => {
    const open = new Set<EventSource>();
    const fail = (source: EventSource) => {
      source.close();
      source.dispatchEvent(new Event("error"));
    };
    let isCut = false;
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        open.add(this);
        // After the page has put its listeners on it.
        if (isCut) setTimeout(() => fail(this));
      }
    };
    Object.assign(window, {
      cutStream(now: boolean) {
        isCut = now;
        if (now) for (const source of open) fail(source);
        open.clear();
      },
    });
  });
  const cut = (now: boolean) =>
    page.evaluate(
      (value) =>
        (window as unknown as { cutStream: (v: boolean) => void }).cutStream(
          value,
        ),
      now,
    );
  return {
    async take() {
      // The context's setOffline does not end a stream that stands.
      await page.route("**/api/v1/**", (route) => route.abort());
      await cut(true);
    },
    async giveBack() {
      await page.unroute("**/api/v1/**");
      await cut(false);
    },
  };
}

test("sends again after an interrupted connection and catches up", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  await member.signIn();
  const connection = await breakableStream(page);
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  say(colleague.userId, general, "vorher");
  await expect(log(page)).toContainText("vorher");

  await connection.take();
  await hydrated(field(page));
  await field(page).fill("ohne Netz");
  await field(page).press("Enter");
  await expect(log(page).getByText(/Nicht gesendet/)).toBeVisible();
  say(colleague.userId, general, "inzwischen");
  await expect(page.getByText(/^Keine Verbindung\. Neue/)).toBeVisible();
  await expect(log(page)).not.toContainText("inzwischen");

  await connection.giveBack();
  await expect(log(page)).toContainText("inzwischen", { timeout: 60_000 });
  await page.getByRole("button", { name: "Erneut senden" }).click();
  await expect(log(page).getByText(/Nicht gesendet/)).toHaveCount(0);
  await expect(log(page).getByText("ohne Netz")).toHaveCount(1);
  await expect
    .poll(() =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.chat_message WHERE channel_id = '${general}' AND body = 'ohne Netz'`,
      ).trim(),
    )
    .toBe("1");
});

/** More than the page holds at once. */
const HISTORY = 450;
const STEP = 300;

/** Written straight into the tables, one request each would take far too long. */
function fill(channelId: string, accounts: string[]) {
  sql(`SET session_replication_role = replica;
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body, created_at)
 SELECT gen_random_uuid(), '${channelId}', n, n,
        (ARRAY['${accounts.join("','")}']::uuid[])[1 + (n / 4) % ${accounts.length}],
        'Nachricht ' || n || repeat(' mit etwas mehr Text dahinter', n % 7),
        now() - (${HISTORY} - n) * interval '7 minutes'
   FROM generate_series(1, ${HISTORY}) n;
UPDATE app.chat_head SET last_position = ${HISTORY}, last_seq = ${HISTORY} WHERE channel_id = '${channelId}';
UPDATE app.chat_channel_member SET read_position = ${HISTORY} WHERE channel_id = '${channelId}';
SET session_replication_role = origin;`);
}

const painted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** The first row that begins in sight, and where. */
const seen = (page: Page) =>
  log(page).evaluate((box) => {
    const { top } = box.getBoundingClientRect();
    const row = [...box.querySelectorAll<HTMLElement>("[data-row]")].find(
      (one) => one.getBoundingClientRect().top > top,
    )!;
    return { key: row.dataset.row!, top: row.getBoundingClientRect().top };
  });

const topOf = (page: Page, key: string) =>
  log(page)
    .locator(`[data-row="${key}"]`)
    .evaluate((row) => row.getBoundingClientRect().top);

test("holds still in a long history and leads to new and old messages", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  fill(general, [member.userId, colleague.userId]);
  await member.signIn();
  const channel = `${chatOfWorkspace(member.workspace.id)}/${general}`;
  await page.goto(channel);
  await expect(log(page)).toContainText(`Nachricht ${HISTORY}`);

  /** How far it is to the upper end of what is there. */
  const room = () =>
    log(page).evaluate(
      (box) => box.scrollHeight - box.clientHeight + box.scrollTop,
    );
  const first = log(page).getByText(/^Nachricht 1\b/);
  for (let step = 0; step < 200; step++) {
    // Older pages come while the end of what is there is near.
    await expect
      .poll(async () => (await room()) >= STEP || (await first.count()) > 0)
      .toBe(true);
    if ((await room()) < STEP) break;
    const before = await seen(page);
    await log(page).evaluate((box, by) => box.scrollBy(0, -by), STEP);
    await painted(page);
    const moved = (await topOf(page, before.key)) - before.top;
    expect(Math.abs(moved - STEP)).toBeLessThanOrEqual(2);
  }
  await expect(first).toBeAttached();

  const still = await seen(page);
  say(colleague.userId, general, "ganz neu");
  const hint = page.getByRole("button", { name: /neue Nachricht/ });
  await expect(hint).toBeVisible();
  await painted(page);
  expect(
    Math.abs((await topOf(page, still.key)) - still.top),
  ).toBeLessThanOrEqual(2);
  await hint.click();
  await expect(log(page).getByText("ganz neu")).toBeInViewport();

  const old = psql(
    "postgres",
    `SELECT id FROM app.chat_message WHERE channel_id = '${general}' AND position = 20`,
  ).trim();
  await goTo(page, `${channel}?nachricht=${old}`);
  await expect(log(page).getByText(/^Nachricht 20\b/)).toBeInViewport();
});

test("finds a new channel and joins it", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  await member.signIn();
  const second = await elsewhere();
  await colleague.signIn(second);
  const theirs = await second.newPage();

  await page.goto(chatOfWorkspace(member.workspace.id));
  const create = page.getByRole("button", { name: "Channel anlegen" });
  await hydrated(create);
  await create.click();
  const sheet = page.getByRole("dialog", { name: "Channel anlegen" });
  await sheet.getByLabel("Name").fill("einkauf");
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(field(page)).toHaveAccessibleName("Nachricht an einkauf");

  await theirs.goto(`${chatOfWorkspace(member.workspace.id)}/durchsuchen`);
  const search = theirs.getByRole("searchbox", {
    name: "Alle Channels suchen",
  });
  await hydrated(search);
  await search.fill("einkauf");
  await theirs.getByRole("button", { name: "einkauf beitreten" }).click();
  await expect(theirs.getByText("Du bist dabei")).toBeVisible();
  await theirs
    .getByRole("main")
    .getByRole("link", { name: /2 Mitglieder/ })
    .click();

  await hydrated(field(theirs));
  await field(theirs).fill("Ich bin dabei");
  await field(theirs).press("Enter");
  await expect(log(page)).toContainText("Ich bin dabei");
});

test("saves quiet hours and mutes a channel", async ({ page, member }) => {
  await member.signIn();
  await page.goto("/hinweise/einstellungen");
  const quiet = page.getByRole("region", { name: "Ruhezeit" });
  const toggle = quiet.getByRole("switch", { name: "Ruhezeit einschalten" });
  await hydrated(toggle);
  await toggle.click();
  await expect(saveMark(quiet)).toBeAttached();
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(quiet.getByText(/bis zum nächsten Tag/)).toBeVisible();

  await page.goto(
    `${chatOfWorkspace(member.workspace.id)}/${generalChannel(member.workspace.id)}`,
  );
  await hydrated(field(page));
  await page.getByRole("button", { name: "Channel-Menü" }).click();
  await page.getByRole("menuitemradio", { name: "Stumm" }).click();
  await expect(
    page
      .getByRole("navigation", { name: "Channels" })
      .getByRole("link", { name: /stumm/ }),
  ).toBeVisible();
});
