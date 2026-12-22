import { baseUrl } from "./stack";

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

/** Sends a form with some inputs replaced by what a person enters. */
export function postForm(
  pathname: string,
  cookie: string,
  fields: Fields,
  entered: Entered = {},
): Promise<Response> {
  const body = new FormData();
  for (const [name, value] of fields) {
    if (!(name in entered)) body.append(name, value);
  }
  for (const [name, value] of Object.entries(entered)) {
    for (const entry of [value].flat()) body.append(name, entry);
  }
  return fetch(new URL(pathname, baseUrl), {
    method: "POST",
    // No keep-alive, see oberflaeche-konten.test.ts.
    headers: {
      Origin: new URL(baseUrl).origin,
      Cookie: cookie,
      Connection: "close",
    },
    body,
    redirect: "manual",
  });
}
