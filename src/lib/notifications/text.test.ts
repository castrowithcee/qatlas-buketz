import { describe, expect, it } from "vitest";
import type { NotifiedAlert, NotifiedInspection, Notification } from "./index";
import { pushMessage } from "./push/message";
import { notificationTarget, notificationText } from "./text";

const item = (
  inspection: Partial<NotifiedInspection>,
  actor: string | null = "Olga",
): Notification => ({
  id: "n",
  event: "inspection",
  events: ["inspection"],
  count: 1,
  actor: actor
    ? { type: "account", tokenName: null, account: { id: "o", name: actor } }
    : null,
  workspaceId: "w",
  projectId: null,
  projectName: null,
  teamspaceId: null,
  personalId: null,
  taskId: null,
  taskTitle: null,
  taskShortId: null,
  pageId: null,
  pageTitle: null,
  baseEntryId: null,
  baseEntryName: null,
  baseTableId: null,
  baseId: null,
  baseName: null,
  commentId: null,
  blockId: null,
  deadlines: null,
  domain: null,
  publicApp: null,
  workspaceAgent: null,
  alert: null,
  chat: null,
  apiToken: null,
  review: null,
  inspection: {
    id: "i",
    kind: "opened",
    memberName: null,
    own: false,
    reason: "Vertretung",
    openedAt: "2026-07-01T10:00:00Z",
    endsAt: null,
    closedAt: null,
    rule: null,
    value: null,
    appliesAt: null,
    ...inspection,
  },
  workspace: null,
  createdOn: "2026-07-01",
  createdAt: "2026-07-01T10:00:00Z",
  readAt: null,
});
const text = (...of: Parameters<typeof item>) => notificationText(item(...of));

describe("a notification about an inspection", () => {
  it("tells the member why and for how long", () => {
    expect(text({})).toBe(
      "hat Zugriff auf deinen persönlichen Bereich, seit 01.07.2026, bis auf Widerruf. Begründung: „Vertretung“",
    );
    expect(
      text({
        endsAt: "2026-08-01T10:00:00Z",
        closedAt: "2026-07-03T10:00:00Z",
      }),
    ).toBe(
      "hatte Zugriff auf deinen persönlichen Bereich, vom 01.07.2026 bis zum 03.07.2026. Begründung: „Vertretung“",
    );
  });

  it("tells the others what they have to do or to know", () => {
    const memberName = "Mia";
    expect(text({ kind: "requested", memberName })).toMatch(
      /^bittet um Zustimmung .+ von Mia, bis auf Widerruf\. Begründung/,
    );
    expect(text({ kind: "approved", memberName, own: true })).toBe(
      "stimmt dem Zugriff auf den persönlichen Bereich von Mia zu",
    );
    expect(text({ kind: "declined", memberName, own: true })).toBe(
      "lehnt den Zugriff auf den persönlichen Bereich von Mia ab",
    );
    expect(text({ memberName, own: true }, null)).toMatch(
      /^Dein Zugriff .+ läuft noch/,
    );
  });

  it("tells of a looser rule, with and without who changed it", () => {
    const rule = {
      kind: "rule_loosened",
      rule: "keep_months",
      value: "12",
      appliesAt: "2026-07-08T10:00:00Z",
    } as const;
    const change =
      "Ab 08.07.2026: Das Protokoll der Zugriffe auf persönliche Bereiche bleibt nur noch 12 Monate erhalten";
    expect(text(rule, null)).toBe(change);
    expect(text(rule)).toBe(`lockert eine Regel des Workspace. ${change}`);
  });

  it("tells the owners when the area of a former member is deleted", () => {
    const deletion = {
      id: null,
      kind: "deletion_announced",
      memberName: "Mia",
      reason: null,
      openedAt: null,
      appliesAt: "2026-07-31T10:00:00Z",
    } as const;
    expect(text(deletion, null)).toBe(
      "Der persönliche Bereich von Mia wird am 31.07.2026 endgültig gelöscht",
    );
    expect(notificationTarget(item(deletion, null))).toBe(
      "/workspaces/w/persoenliche-bereiche",
    );
  });

  it("leads to where it goes on", () => {
    const target = (...of: Parameters<typeof item>) =>
      notificationTarget(item(...of));
    const memberName = "Mia";
    const own = "/workspaces/w/persoenlich/zugriffe";
    expect(target({})).toBe(own);
    expect(target({ id: null, kind: "rule_loosened" })).toBe(own);
    expect(target({ kind: "approved", memberName, own: true })).toBe(
      "/workspaces/w/einsicht/i",
    );
    for (const rest of [
      { kind: "requested" },
      { kind: "declined", own: true },
      { own: true, closedAt: "2026-07-03T10:00:00Z" },
    ] as const) {
      expect(target({ memberName, ...rest })).toBe(
        "/workspaces/w/persoenliche-bereiche",
      );
    }
  });

  it("keeps the reason off a locked screen", () => {
    expect(pushMessage(item({})).body).not.toContain("Vertretung");
  });
});

describe("a notification about a deleted workspace", () => {
  const about = (
    event: "workspace_deleted" | "workspace_restored",
    restorableUntil: string | null = null,
    actor: string | null = "Olga",
  ): Notification => ({
    ...item({}, actor),
    event,
    events: [event],
    inspection: null,
    workspace: { name: "Werkstatt", restorableUntil },
  });

  it("tells until when it can be taken back, and leads nowhere inside", () => {
    const deleted = about("workspace_deleted", "2026-07-31T10:00:00Z");
    expect(notificationText(deleted)).toBe(
      "hat den Workspace „Werkstatt“ gelöscht. Bis zum 31.07.2026 kann ihn jeder Owner zurückholen",
    );
    expect(notificationTarget(deleted)).toBe("/");
    expect(notificationText(about("workspace_deleted", null, null))).toBe(
      "Der Workspace „Werkstatt“ wurde gelöscht",
    );
    expect(pushMessage(deleted)).toMatchObject({
      title: "Olga",
      body: expect.stringContaining("„Werkstatt“ gelöscht"),
    });
  });

  it("leads into the workspace once it is back", () => {
    const restored = about("workspace_restored");
    expect(notificationText(restored)).toBe(
      "hat den Workspace „Werkstatt“ zurückgeholt",
    );
    expect(notificationTarget(restored)).toBe("/workspaces/w/projekte");
  });
});

it("says which domain lost its proof and leads to the teamspace", () => {
  const lost: Notification = {
    ...item({}, null),
    event: "domain_lost",
    events: ["domain_lost"],
    teamspaceId: "t",
    inspection: null,
    domain: { hostname: "docs.example.com" },
  };
  expect(notificationText(lost)).toContain("docs.example.com fehlt");
  expect(notificationTarget(lost)).toBe("/workspaces/w/wissen/t");
  expect(notificationText({ ...lost, event: "domain_ended" })).toContain(
    "nicht mehr ausgeliefert",
  );
});

it("says which public app soon takes nothing more and leads to the apps of its base", () => {
  const near: Notification = {
    ...item({}, null),
    event: "app_limit",
    events: ["app_limit"],
    inspection: null,
    publicApp: { id: "a", name: "Weinprobe", baseId: "b" },
  };
  expect(notificationText(near)).toContain("„Weinprobe“ nimmt heute bald");
  expect(notificationTarget(near)).toBe("/workspaces/w/bases/b/apps");
});

it("says which agent of the workspace nobody is responsible for any more", () => {
  const unattended: Notification = {
    ...item({}, null),
    event: "agent_unattended",
    events: ["agent_unattended"],
    inspection: null,
    workspaceAgent: { id: "a", name: "Martina" },
  };
  expect(notificationText(unattended)).toContain("„Martina“");
  expect(notificationTarget(unattended)).toBe(
    "/workspaces/w/einstellungen/agents",
  );
});

describe("a notification about much in a short time", () => {
  const place = {
    state: "available",
    id: "p",
    kind: "project",
    name: "Katalog",
  } as const;
  const HIDDEN = { state: "hidden", id: null, kind: null, name: null } as const;
  const alert = (
    more: Partial<NotifiedAlert> = {},
    actor: Notification["actor"] = item({}).actor,
  ): Notification => ({
    ...item({}, null),
    event: "mass_action",
    events: ["mass_action"],
    actor,
    inspection: null,
    alert: {
      id: "a",
      lineId: "l",
      action: "deleted",
      actor: { type: "person", account: null, token: null, automation: null },
      contents: 1027,
      startedAt: "2026-07-01T07:42:10.000Z",
      endedAt: "2026-07-01T07:49:00.000Z",
      place,
      morePlaces: 0,
      open: 1,
      ...more,
    },
  });
  const WAY =
    " Ab wann Qatlas One das meldet, stellst du im Protokoll unter „Protokoll einstellen“ ein";

  it("tells how much, what, where, how long and where to set it, and leads to the line", () => {
    expect(notificationText(alert())).toBe(
      `hat innerhalb von 7 Minuten 1.027 Inhalte im Projekt „Katalog“ gelöscht.${WAY}`,
    );
    expect(
      notificationText(
        alert({
          action: "exported",
          endedAt: "2026-07-01T07:42:10.000Z",
          morePlaces: 2,
          open: 3,
        }),
      ),
    ).toBe(
      `hat innerhalb von einer Minute 1.027 Inhalte im Projekt „Katalog“ und an 2 weiteren Orten exportiert. 2 frühere Vorgänge sind noch nicht geprüft.${WAY}`,
    );
    expect(notificationTarget(alert())).toBe(
      "/workspaces/w/protokoll?vorgang=l",
    );
  });

  it("names no place that may not be told, and nobody without an account", () => {
    expect(
      notificationText(alert({ place: HIDDEN, action: "moved" }, null)),
    ).toBe(
      `Jemand ohne Konto hat innerhalb von 7 Minuten 1.027 Inhalte verschoben.${WAY}`,
    );
    expect(notificationText(alert({ place: HIDDEN, morePlaces: 1 }))).toContain(
      "Inhalte an 2 Orten gelöscht",
    );
  });

  it("does not name a deleted place on a phone, which is the title of something deleted", () => {
    expect(pushMessage(alert())).toMatchObject({
      title: "Olga",
      body: expect.stringContaining("im Projekt „Katalog“"),
    });
    const { body } = pushMessage(
      alert({ place: { ...place, state: "trashed" } }),
    );
    expect(body).toContain("1.027 Inhalte gelöscht");
    expect(body).not.toContain("Katalog");
  });
});

describe("a notification about a token that ends", () => {
  const ending: Notification = {
    ...item({}, null),
    event: "token_expiry",
    events: ["token_expiry"],
    workspaceId: null,
    inspection: null,
    apiToken: {
      id: "t",
      name: "Laptop",
      expiresAt: "2026-07-01T11:59:59Z",
      workspaceAgent: null,
    },
  };

  it("names the token and the day in the zone of the account", () => {
    expect(notificationText(ending)).toBe(
      "Dein Token „Laptop“ läuft am 01.07.2026 ab",
    );
    expect(notificationText(ending, "Pacific/Auckland")).toBe(
      "Dein Token „Laptop“ läuft am 01.07.2026 ab",
    );
    expect(pushMessage(ending, "Pacific/Kiritimati").body).toBe(
      "Dein Token „Laptop“ läuft am 02.07.2026 ab",
    );
  });

  it("names the agent of a workspace and leads to its agents", () => {
    const its = {
      ...ending,
      apiToken: {
        ...ending.apiToken!,
        workspaceAgent: { name: "Martina", workspaceId: "w" },
      },
    };
    expect(notificationText(its)).toBe(
      "Das Token „Laptop“ des Agents „Martina“ läuft am 01.07.2026 ab",
    );
    expect(notificationTarget(its)).toBe("/workspaces/w/einstellungen/agents");
  });

  it("leads to that token", () => {
    expect(notificationTarget(ending)).toBe("/konto/tokens#token-t");
  });
});

describe("a notification about a page to check again", () => {
  const due: Notification = {
    ...item({}, null),
    event: "page_review",
    events: ["page_review"],
    inspection: null,
    projectId: "p",
    pageId: "s",
    pageTitle: "Preisliste",
    review: { kind: "due", dueOn: "2027-01-05", isOpen: true, standsIn: false },
  };

  it("names the page and the day, which no time zone moves", () => {
    const text = "Erneut zu prüfen: „Preisliste“, fällig am 05.01.2027";
    expect(notificationText(due, "Pacific/Pago_Pago")).toBe(text);
    expect(pushMessage(due).body).toBe(text);
    expect(
      notificationText({ ...due, review: { ...due.review!, kind: "soon" } }),
    ).toBe("Bald erneut zu prüfen: „Preisliste“, fällig am 05.01.2027");
    expect(notificationTarget(due)).toBe(
      "/workspaces/w/projekte/p/dokumentation/s",
    );
  });

  it("says why somebody else is told", () => {
    expect(
      notificationText({ ...due, review: { ...due.review!, standsIn: true } }),
    ).toBe(
      "Erneut zu prüfen: „Preisliste“, fällig am 05.01.2027. Die verantwortliche Person hat keinen Zugriff mehr",
    );
  });
});

describe("a notification of the chat", () => {
  const told = (
    event: "chat_mention" | "chat_direct" | "chat_reply" | "chat_message",
    count: number,
    chat: Partial<NonNullable<Notification["chat"]>> = {},
  ): Notification => ({
    ...item({}),
    ...{ event, events: [event], count, inspection: null },
    chat: {
      ...{ channelId: "c", kind: "open", channelName: "Technik" },
      ...{ threadId: null, messageId: "m", ...chat },
    },
  });
  const direct = { kind: "direct", channelName: "Olga" } as const;
  const thread = { threadId: "t" };

  it("names the channel and how many there are", () => {
    for (const [one, says] of [
      [told("chat_mention", 1), "hat dich in „Technik“ erwähnt"],
      [
        told("chat_mention", 3, thread),
        "hat dich in einem Thread in „Technik“ erwähnt (3 Erwähnungen)",
      ],
      [
        told("chat_mention", 1, direct),
        "hat dich in einer Direktnachricht erwähnt",
      ],
      [told("chat_direct", 1, direct), "hat dir geschrieben"],
      [told("chat_direct", 99, direct), "hat dir geschrieben (99 Nachrichten)"],
      [
        told("chat_direct", 100, direct),
        "hat dir geschrieben (mehr als 99 Nachrichten)",
      ],
      [
        told("chat_reply", 2, thread),
        "hat in einem Thread in „Technik“ geantwortet (2 Antworten)",
      ],
      [told("chat_message", 1), "hat in „Technik“ geschrieben"],
    ] as const) {
      expect(notificationText(one)).toBe(says);
      expect(pushMessage(one).title).toBe("Olga");
    }
  });

  it("names the agent that wrote, and its conversation as a direct message", () => {
    const account = { id: "a", name: "Olga" };
    const by = (one: Notification, workspaceAgent?: true): Notification => ({
      ...one,
      actor: {
        ...{ type: "agent", tokenName: "Martina" },
        account: workspaceAgent
          ? { id: "v", name: "Martina", workspaceAgent }
          : account,
      },
    });
    const talk = { kind: "agent", channelName: "Martina" } as const;
    expect(pushMessage(by(told("chat_direct", 1, talk)))).toMatchObject({
      title: "Agent ‚Martina‘ für Olga",
      body: "hat dir geschrieben",
    });
    expect(pushMessage(by(told("chat_mention", 1, talk), true))).toMatchObject({
      title: "Agent ‚Martina‘ des Workspace",
      body: "hat dich in einer Direktnachricht erwähnt",
    });
  });

  it("leads to the message, or to where several begin", () => {
    const chat = "/workspaces/w/chat/c";
    for (const [one, path] of [
      [told("chat_mention", 1), `${chat}?nachricht=m`],
      [told("chat_mention", 3), `${chat}?nachricht=m`],
      [told("chat_mention", 1, thread), `${chat}?thread=t&nachricht=m`],
      [told("chat_direct", 1, direct), `${chat}?nachricht=m`],
      [told("chat_direct", 2, direct), chat],
      [told("chat_reply", 2, thread), `${chat}?thread=t`],
    ] as const) {
      expect(notificationTarget(one)).toBe(path);
    }
  });

  it("cuts a long name of a channel for a phone", () => {
    expect(
      pushMessage(told("chat_mention", 1, { channelName: "x".repeat(200) }))
        .body,
    ).toBe(`hat dich in „${"x".repeat(79)}…“ erwähnt`);
  });
});
