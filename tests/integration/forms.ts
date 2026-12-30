import { baseUrl, compose } from "./stack";

// The forms of the pages, as a browser without JavaScript sends them.

const decode = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const attribute = (tag: string, name: string) =>
  decode(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "");

export type Fields = [string, string][];

/** What the token form always sends for its levels, as preset. */
export const LEVEL_FIELDS: Fields = [
  ["level.projects", "edit"],
  ["level.knowledge", "edit"],
  ["level.bases", "edit"],
  ["level.chat", "none"],
  ["right.delete", "1"],
];
/** What a browser sends for the form that holds the marker, when nothing is entered. */
export function formOf(html: string, marker: string): Fields {
  const form = html
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes(marker));
  if (!form) throw new Error(`no form with ${marker}`);
  const fields: Fields = [];
  for (const [tag] of form.matchAll(
    /<input[^>]*>|<textarea[^>]*>[\s\S]*?<\/textarea>|<select[^>]*>[\s\S]*?<\/select>/g,
  )) {
    const name = attribute(tag, "name");
    if (tag.startsWith("<input")) {
      if (attribute(tag, "type") === "checkbox" && !/\schecked=/.test(tag)) {
        continue;
      }
      fields.push([name, attribute(tag, "value")]);
    } else if (tag.startsWith("<textarea")) {
      fields.push([name, decode(tag.replace(/<[^>]*>/g, ""))]);
    } else {
      const options = tag.match(/<option[^>]*>/g) ?? [];
      const chosen = options.find((o) => /\sselected=/.test(o)) ?? options[0];
      if (chosen) fields.push([name, attribute(chosen, "value")]);
    }
  }
  return fields;
}

/** The form of one value of a task. The checkbox above the task sends the status too. */
export function valueFormOf(html: string, control: string): Fields {
  return formOf(html, `data-control="${control}"`);
}

export type Entered = Record<string, string | string[]>;

/** The fields with some inputs replaced by what a person enters. */
const filled = (fields: Fields, entered: Entered): Fields => [
  ...fields.filter(([name]) => !(name in entered)),
  ...Object.entries(entered).flatMap(([name, value]) =>
    [value].flat().map((entry): [string, string] => [name, entry]),
  ),
];

function post(
  pathname: string,
  cookie: string,
  body: Fields | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  let sent: FormData | string = "";
  if (typeof body === "string") sent = body;
  else {
    sent = new FormData();
    for (const [name, value] of body) sent.append(name, value);
  }
  return fetch(new URL(pathname, baseUrl), {
    method: "POST",
    headers: {
      Origin: new URL(baseUrl).origin,
      Cookie: cookie,
      ...headers,
    },
    body: sent,
    redirect: "manual",
  });
}

/** Sends a form with some inputs replaced by what a person enters. */
export const postForm = (
  pathname: string,
  cookie: string,
  fields: Fields,
  entered: Entered = {},
) => post(pathname, cookie, filled(fields, entered));

/**
 * Calls the action of the form, whose first argument is its previous state, like the scripts of a
 * page do. The answer holds what the action returned.
 */
export async function callAction(
  pathname: string,
  cookie: string,
  fields: Fields,
  entered: Entered = {},
): Promise<string> {
  const reference = fields.find(([name]) => /^\$ACTION_\d+:0$/.test(name))![1];
  const { id } = JSON.parse(reference) as { id: string };
  return invoke(
    pathname,
    cookie,
    id,
    filled(
      fields.filter(([name]) => !name.startsWith("$ACTION_")),
      entered,
    ),
  );
}

/** The id of a server action that the page of an address calls without a form in its HTML. */
export async function actionId(
  pathname: string,
  cookie: string,
  action: string,
): Promise<string> {
  const page = await fetch(new URL(pathname, baseUrl), {
    headers: { Cookie: cookie },
  });
  const scripts = new Set(
    (await page.text()).match(/\/_next\/static\/chunks\/[^"\\ ]+\.js/g),
  );
  for (const script of scripts) {
    const code = await (await fetch(new URL(script, baseUrl))).text();
    const id = code.match(
      new RegExp(`"([0-9a-f]{40,})",[^"]{0,200}"${action}"`),
    )?.[1];
    if (id) return id;
  }
  throw new Error(`no action ${action} on ${pathname}`);
}

async function postAction(
  pathname: string,
  cookie: string,
  id: string,
  fields: Fields,
  argumentList: string,
): Promise<string> {
  const body = fields.map(([name, value]): [string, string] => [
    `_1_${name}`,
    value,
  ]);
  const response = await post(
    pathname,
    cookie,
    [...body, ["0", argumentList]],
    { "Next-Action": id, Accept: "text/x-component" },
  );
  return response.text();
}

/** Calls an action that takes its previous state and a form, and gives what it returned. */
export const invoke = (
  pathname: string,
  cookie: string,
  id: string,
  fields: Fields,
) => postAction(pathname, cookie, id, fields, '[null,"$K1"]');

/** The same for an action that only takes the form. */
export const invokeForm = (
  pathname: string,
  cookie: string,
  id: string,
  fields: Fields,
) => postAction(pathname, cookie, id, fields, '["$K1"]');

/** The id of an action in the build. "folder:name" picks one of several with the same name. */
export function idOf(action: string): string {
  const [name, folder = ""] = action.split(":").reverse();
  const manifest = JSON.parse(
    compose([
      "exec",
      "-T",
      "app",
      "cat",
      ".next/server/server-reference-manifest.json",
    ]),
  ) as {
    node: Record<string, { exportedName?: string; filename?: string }>;
  };
  return Object.entries(manifest.node).find(
    ([, { exportedName, filename = "" }]) =>
      exportedName === name && filename.includes(folder),
  )![0];
}

/** Calls an action that no server rendered form refers to, by its name in the build. */
export const callByName = (
  name: string,
  pathname: string,
  cookie: string,
  fields: Fields,
): Promise<string> =>
  callAction(pathname, cookie, [
    ["$ACTION_1:0", JSON.stringify({ id: idOf(name) })],
    ...fields,
  ]);

/** The same for an action that takes plain values instead of a form. */
export async function callWithValues(
  name: string,
  pathname: string,
  cookie: string,
  values: unknown[],
): Promise<string> {
  const response = await post(pathname, cookie, JSON.stringify(values), {
    "Next-Action": idOf(name),
    Accept: "text/x-component",
    "Content-Type": "text/plain;charset=UTF-8",
  });
  return response.text();
}
