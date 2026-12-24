import { describe, expect, it } from "vitest";
import { baseFormatSchema } from "@/lib/import/bases/format";
import { colorOf, convert } from "./data/uebernahme-seatable/convert";
import { seaTable } from "./data/uebernahme-seatable/answers";
import expected from "./data/uebernahme-seatable/expected-import.json";

const SERVER = "cloud.seatable.io";
const build = (api = seaTable()) => convert(api, SERVER, 2);

describe("the example of docs/import-seatable.md", () => {
  it("is built from the answers of SeaTable", () => {
    expect(build()).toEqual(expected);
  });

  it("is a file of the base format", () => {
    expect(baseFormatSchema.safeParse(expected).error).toBeUndefined();
  });

  it("reads all links of a cell that the row list cuts after 50", () => {
    const api = seaTable();
    const tasks = Array.from(
      { length: 55 },
      (_, n) => `task-extra-${String(n).padStart(2, "0")}`,
    );
    const calls: number[] = [];
    const many = build({
      ...api,
      rows: (table, start, limit) => {
        const all = [
          ...api.rows(table, 0, 2),
          ...api.rows(table, 2, 2),
          ...(table.name === "Tasks"
            ? tasks.map((_id) => ({ _id, Title: _id }))
            : []),
        ].map((row) =>
          row._id === "project-rollout"
            ? {
                ...row,
                Tasks: tasks.slice(0, 50).map((row_id) => ({ row_id })),
              }
            : row,
        );
        return all.slice(start, start + limit);
      },
      count: (table) => api.count(table) + (table.name === "Tasks" ? 55 : 0),
      links: (table, key, rows) => {
        if (table.name !== "Projects" || key !== "p002") {
          return api.links(table, key, rows);
        }
        const [{ row_id, offset, limit }] = rows as [(typeof rows)[number]];
        calls.push(offset);
        return {
          [row_id]: tasks
            .slice(offset, offset + limit)
            .map((id) => ({ row_id: id })),
        };
      },
    });
    const rollout = many.tables[2]!.entries.find(
      ({ id }) => id === "project-rollout",
    )!;
    expect((rollout.values as Record<string, unknown>).p002).toEqual(tasks);
    expect(calls).toEqual([0, 50]);
  });

  it("stops when rows are missing or the token leads elsewhere", () => {
    const api = seaTable();
    expect(() => build({ ...api, count: () => 99 })).toThrow("Incomplete");
    expect(() => convert(api, "seatable.example.test", 2)).toThrow(
      "Unexpected",
    );
  });

  it("takes the color from the hue", () => {
    expect(
      ["#46A1FD", "#DC82D2", "#ADDF84", "#C2C2C2", "#FF8000", "#F4667C"].map(
        colorOf,
      ),
    ).toEqual(["blue", "pink", "green", "gray", "orange", "red"]);
  });
});
