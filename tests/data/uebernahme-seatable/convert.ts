import type { Color } from "@/lib/catalogs/rules";

// The reference for docs/import-seatable.md and docs/import-seatable-column-types.md: it follows the
// guide and builds the file from the answers of SeaTable.

type Json = Record<string, unknown>;
export type Column = {
  key: string;
  name: string;
  type: string;
  description?: unknown;
  data?: Json | null;
};
export type Table = {
  _id: string;
  name: string;
  description?: string;
  columns: Column[];
};
export type Row = Json & { _id: string };
export type Linked = { row_id: string; display_value?: unknown };
export type LinkRequest = { row_id: string; offset: number; limit: number };
export type SeaTable = {
  token: { dtable_uuid: string; dtable_name: string; dtable_server: string };
  metadata: { tables: Table[] };
  users: { user_list: { email: string; name: string }[] };
  rows: (table: Table, start: number, limit: number) => Row[];
  count: (table: Table) => number;
  links: (
    table: Table,
    key: string,
    rows: LinkRequest[],
  ) => Record<string, Linked[]>;
};

const PAGE = 50;

export function convert(api: SeaTable, server: string, pageSize = 1000) {
  const { dtable_server, dtable_uuid, dtable_name } = api.token;
  const gateway = new URL(dtable_server.replace(/\/$/, ""));
  if (gateway.host !== server || !gateway.pathname.endsWith("/api-gateway")) {
    throw new Error("Unexpected dtable_server");
  }
  const { tables } = api.metadata;
  const names = new Map(
    api.users.user_list.map(({ email, name }) => [email, name]),
  );
  const nameOf = (id: string) => names.get(id) ?? id;
  const persons = new Set<string>();
  const files: Json[] = [];

  const rows = new Map(
    tables.map((table) => [table._id, readRows(api, table, pageSize)]),
  );

  const fileTables = tables.map((table) => {
    const own = rows.get(table._id)!;
    const columns = table.columns.filter(({ type }) => type !== "button");
    const plans = columns.map((column) =>
      planColumn(column, table, tables, own),
    );
    const links = new Map(
      columns
        .filter(({ type }) => type === "link")
        .map(({ key, name }) => [key, readLinks(api, table, key, name, own)]),
    );
    const entries = own.map((row) => {
      const values: Json = {};
      for (const [index, column] of columns.entries()) {
        const { type } = plans[index]!;
        const raw = row[column.name] ?? row[column.key];
        if (
          ["created_at", "updated_at", "created_by", "updated_by"].includes(
            type,
          )
        ) {
          continue;
        }
        if (column.type === "link") {
          values[column.key] = links.get(column.key)!.get(row._id) ?? [];
        } else if (isEmpty(raw)) {
          values[column.key] = null;
        } else if (type === "file") {
          values[column.key] = (raw as unknown[]).map((item, at) => {
            const id = `${row._id}.${column.key}.${at}`;
            files.push({ id, ...fileOf(item, server, id) });
            return id;
          });
        } else {
          values[column.key] = valueOf(column, type, raw);
        }
      }
      const entry: Json = { id: row._id, values };
      for (const [to, from] of [
        ["createdAt", "_ctime"],
        ["createdBy", "_creator"],
        ["updatedAt", "_mtime"],
        ["updatedBy", "_last_modifier"],
      ] as const) {
        const value = row[from];
        if (typeof value !== "string" || value === "") continue;
        entry[to] = value;
        if (to.endsWith("By")) persons.add(value);
      }
      return entry;
    });
    return {
      id: table._id,
      name: name(table.name, table._id),
      ...(table.description && { description: table.description }),
      fields: plans,
      entries,
    };
  });

  function planColumn(
    column: Column,
    table: Table,
    all: Table[],
    own: Row[],
  ): Json & { type: string } {
    const { key, type, description } = column;
    const data = column.data ?? {};
    const text =
      typeof description === "string"
        ? description
        : (description as Json | null | undefined)?.text;
    const field: Json & { type: string } = {
      id: key,
      name: name(column.name, key),
      type,
      sourceType: type,
      ...(text ? { description: text } : {}),
    };
    switch (type) {
      case "text":
      case "email":
      case "url":
      case "checkbox":
      case "link":
        break;
      case "long-text":
        field.type = "long_text";
        break;
      case "rate":
        field.type = "number";
        break;
      case "number": {
        const format = numberFormat(data);
        if (format) field.format = format;
        break;
      }
      case "date":
        field.type = String(data.format).includes("HH:mm")
          ? "date_time"
          : "date";
        break;
      case "single-select":
      case "multiple-select":
        field.type =
          type === "single-select" ? "single_select" : "multi_select";
        field.options = (data.options as Json[] | undefined)?.map((option) => {
          const color = colorOf(option.color);
          return {
            id: String(option.id),
            name: name(String(option.name), String(option.id)),
            ...(color && { color }),
          };
        });
        break;
      case "collaborator":
        field.type = own.some(
          (row) => ((row[column.name] as unknown[] | null)?.length ?? 0) > 1,
        )
          ? "collaborator"
          : "person";
        break;
      case "creator":
        field.type = "created_by";
        break;
      case "last-modifier":
        field.type = "updated_by";
        break;
      case "ctime":
        field.type = "created_at";
        break;
      case "mtime":
        field.type = "updated_at";
        break;
      case "file":
      case "image":
        field.type = "file";
        break;
      case "formula":
        field.type = data.result_type === "number" ? "number" : "text";
        if (typeof data.formula === "string") field.formula = data.formula;
        break;
      case "link-formula": {
        const lookup = lookupOf(data, table, all);
        if (lookup) {
          field.type = "lookup";
          field.lookup = lookup;
        } else {
          field.type = "link-formula";
          field.sourceType = `link-formula (${String(data.formula)})`;
        }
        break;
      }
    }
    if (type === "link") {
      const to = linkedTable(data, table, all);
      const other = to.columns.find(
        (one) =>
          one !== column &&
          one.type === "link" &&
          one.data?.link_id === data.link_id,
      );
      field.link = {
        kind: "entry",
        multiple: data.is_multiple !== false,
        table: to._id,
        otherSide: other?.key ?? null,
      };
    }
    return field;
  }

  function valueOf(column: Column, type: string, raw: unknown): unknown {
    const data = column.data ?? {};
    switch (column.type) {
      case "number": {
        const value = raw as number;
        return data.format === "percent"
          ? Number((value * 100).toFixed(10))
          : value;
      }
      case "date":
        return type === "date" && /^\d{4}-\d{2}-\d{2}/.test(String(raw))
          ? String(raw).slice(0, 10)
          : raw;
      case "duration":
        return duration(Number(raw), data.duration_format === "h:mm");
      case "single-select":
        return optionId(data, raw);
      case "multiple-select":
        return (raw as unknown[]).map((one) => optionId(data, one));
      case "collaborator": {
        const ids = raw as string[];
        if (type !== "person") return ids.map(nameOf).join(", ");
        persons.add(ids[0]!);
        return ids[0];
      }
      case "geolocation": {
        const { lat, lng, country_region } = raw as Json;
        if (lat !== undefined && lng !== undefined) return `${lat}, ${lng}`;
        return country_region ?? asText(raw);
      }
      case "digital-sign": {
        const { username, sign_time, sign_image_url } = raw as Json;
        return [
          username && nameOf(String(username)),
          sign_time,
          sign_image_url && address(String(sign_image_url), server),
        ]
          .filter(Boolean)
          .join(", ");
      }
      case "formula":
      case "link-formula":
        if (Array.isArray(raw)) return raw.map(asText);
        return typeof raw === "object" ? asText(raw) : raw;
      case "text":
      case "long-text":
      case "email":
      case "url":
      case "checkbox":
      case "rate":
        return raw;
      default:
        return asText(raw);
    }
  }

  return {
    format: "qatlas-one-base",
    formatVersion: 1,
    source: `seatable:${dtable_uuid}`,
    base: { name: dtable_name },
    persons: [...persons].sort().map((id) => ({ id, name: nameOf(id) })),
    files,
    tables: fileTables,
  };
}

function readRows(api: SeaTable, table: Table, pageSize: number): Row[] {
  const rows: Row[] = [];
  let page: Row[];
  do {
    page = api.rows(table, rows.length, pageSize);
    rows.push(...page);
  } while (page.length === pageSize);
  if (
    api.count(table) !== rows.length ||
    new Set(rows.map(({ _id }) => _id)).size !== rows.length
  ) {
    throw new Error(`Incomplete rows of ${table.name}`);
  }
  const key = (row: Row) => [String(row._ctime ?? ""), row._id] as const;
  return rows.sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return compare(x[0], y[0]) || compare(x[1], y[1]);
  });
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The row ids at each row that has links, all of them. */
function readLinks(
  api: SeaTable,
  table: Table,
  key: string,
  column: string,
  rows: Row[],
): Map<string, string[]> {
  const listed = new Map(
    rows.flatMap((row) => {
      const list = (row[column] ?? row[key]) as unknown[] | null | undefined;
      return list?.length ? [[row._id, list.length] as const] : [];
    }),
  );
  const found = new Map<string, string[]>(
    [...listed.keys()].map((id) => [id, []]),
  );
  let pending = [...listed.keys()];
  while (pending.length > 0) {
    const next: string[] = [];
    for (let at = 0; at < pending.length; at += PAGE) {
      const batch = pending.slice(at, at + PAGE);
      const answer = api.links(
        table,
        key,
        batch.map((row_id) => ({
          row_id,
          offset: found.get(row_id)!.length,
          limit: PAGE,
        })),
      );
      for (const id of batch) {
        const got = answer[id] ?? [];
        const all = found.get(id)!;
        all.push(...got.map(({ row_id }) => row_id));
        if (
          got.length === PAGE ||
          (got.length > 0 && all.length < listed.get(id)!)
        ) {
          next.push(id);
        }
      }
    }
    pending = next;
  }
  return found;
}

function linkedTable(data: Json, table: Table, all: Table[]): Table {
  const id = [data.table_id, data.other_table_id].find(
    (id) => id !== table._id,
  );
  return all.find(({ _id }) => _id === (id ?? table._id))!;
}

function lookupOf(data: Json, table: Table, all: Table[]) {
  const link = table.columns.find(
    ({ key, type }) => key === data.link_column_key && type === "link",
  );
  if (!link || data.include_condition || data.level2_linked_table_column_key) {
    return null;
  }
  const through = { link: link.key };
  if (data.formula === "count_links") {
    return { ...through, aggregation: "count", field: null };
  }
  const target = linkedTable(link.data ?? {}, table, all).columns.find(
    ({ key, type }) =>
      key === data.column_key_in_linked_record && type !== "button",
  );
  const aggregation =
    data.formula === "lookup"
      ? "list"
      : data.formula === "rollup" &&
          ["sum", "average", "min", "max"].includes(String(data.summary_method))
        ? String(data.summary_method)
        : null;
  return target && aggregation
    ? { ...through, aggregation, field: target.key }
    : null;
}

const isEmpty = (raw: unknown) =>
  raw === undefined ||
  raw === null ||
  raw === "" ||
  (Array.isArray(raw) && raw.length === 0);

const name = (text: string, id: string) => text.slice(0, 200).trim() || id;

function asText(raw: unknown): string {
  if (Array.isArray(raw)) return raw.map(asText).join(", ");
  if (typeof raw === "object" && raw !== null) {
    const { display_value, name } = raw as Json;
    return String(display_value ?? name ?? JSON.stringify(raw));
  }
  return String(raw);
}

function optionId(data: Json, raw: unknown): string {
  const options = (data.options ?? []) as Json[];
  const found =
    options.find(({ name }) => name === raw) ??
    options.find(({ id }) => String(id) === raw);
  return found ? String(found.id) : String(raw);
}

export function colorOf(hex: unknown): Color | undefined {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return;
  const [r, g, b] = [1, 3, 5].map((at) =>
    parseInt(hex.slice(at, at + 2), 16),
  ) as [number, number, number];
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (max === 0 || delta / max < 0.2) return "gray";
  const sixth =
    max === r
      ? (g - b) / delta
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  const hue = (sixth * 60 + 360) % 360;
  if (hue < 15 || hue >= 345) return "red";
  if (hue < 45) return "orange";
  if (hue < 70) return "yellow";
  if (hue < 160) return "green";
  if (hue < 195) return "teal";
  if (hue < 255) return "blue";
  return hue < 290 ? "purple" : "pink";
}

const CURRENCY: Record<string, string> = {
  dollar: "USD",
  euro: "EUR",
  yuan: "CNY",
  "€": "EUR",
  $: "USD",
  "£": "GBP",
  "¥": "CNY",
};
function numberFormat(data: Json) {
  if (data.format === "percent") return { kind: "percent" };
  const unit = String(
    data.format === "custom_currency" ? data.currency_symbol : data.format,
  );
  const currency =
    CURRENCY[unit] ?? (/^[A-Z]{3}$/.test(unit) ? unit : undefined);
  return currency && { kind: "currency", currency };
}

function duration(seconds: number, short: boolean): string {
  const all = Math.abs(Math.round(seconds));
  const two = (part: number) => String(part).padStart(2, "0");
  const rest = all % 60;
  const text = `${Math.floor(all / 3600)}:${two(Math.floor(all / 60) % 60)}`;
  const sign = seconds < 0 ? "-" : "";
  return `${sign}${text}${short && rest === 0 ? "" : `:${two(rest)}`}`;
}

/** undefined when it is no http or https address. */
function address(value: string, server: string): string | undefined {
  const url = URL.parse(value, `https://${server}`);
  return url && /^https?:$/.test(url.protocol) ? url.href : undefined;
}

function fileOf(item: unknown, server: string, id: string): Json {
  const file = (typeof item === "string" ? { url: item } : item) as Json;
  const url = address(String(file.url), server);
  let own = file.name as string | undefined;
  if (!own) {
    const last = String(file.url).split("/").pop()!;
    try {
      own = decodeURIComponent(last);
    } catch {
      own = last;
    }
  }
  return {
    name: name(own, id),
    ...(typeof file.size === "number" && { size: file.size }),
    ...(url && { address: url }),
  };
}
