import { describe, expect, it } from "vitest";
import { dateOfDay, dayNumber, moveToDay } from "./calendar-days";
import type { TaskDate } from "./rules";
import {
  findOverlaps,
  reschedule,
  type ScheduleDates,
  type ScheduledTask,
  type ScheduleOptions,
} from "./schedule";

const zone = "Europe/Berlin";
const on = (date: string): TaskDate => ({ date });
/** Days of January 2027, which begins on a Friday: the 4th is a Monday. */
const day = (number: number) =>
  on(dateOfDay(dayNumber("2027-01-01") + number - 1));
const dates = (start: number | null, end: number | null): ScheduleDates => ({
  planned: start === null ? null : day(start),
  deadline: end === null ? null : day(end),
});
const task = (
  id: string,
  start: number | null,
  end: number | null,
  more: Partial<ScheduledTask> = {},
): ScheduledTask => ({
  id,
  ...dates(start, end),
  milestone: false,
  open: true,
  editable: true,
  ...more,
});
/** "b<a" for b waits for a. */
const waits = (...links: string[]) =>
  links.map((link) => {
    const [taskId, blockerId] = link.split("<");
    return { taskId: taskId!, blockerId: blockerId! };
  });

/** Moves the first task, and gives the changes as id: [planned, deadline] and the conflicts as "b<a". */
function run(
  tasks: ScheduledTask[],
  links: string[],
  to: Partial<ScheduleDates>,
  options: Partial<ScheduleOptions> = {},
) {
  const result = reschedule(tasks[0]!.id, to, tasks, waits(...links), {
    rule: "none",
    skipWeekends: false,
    timeZone: zone,
    ...options,
  });
  if (result.status !== "ok") return result;
  return {
    changes: Object.fromEntries(
      result.changes.map(({ id, after }) => [id, after]),
    ),
    conflicts: result.conflicts.map(
      ({ taskId, blockerId, reason }) => `${taskId}<${blockerId} ${reason}`,
    ),
    followed: result.followed,
  };
}
const overlap = { rule: "overlap" } as const;
const gap = { rule: "gap" } as const;

describe("none", () => {
  it("changes the named task alone and shows what overlaps", () => {
    expect(
      run([task("a", 1, 3), task("b", 4, 6)], ["b<a"], dates(2, 4)),
    ).toEqual({
      changes: { a: dates(2, 4) },
      conflicts: ["b<a overlap"],
      followed: [],
    });
  });

  it("sees no conflict where the next begins the day after", () => {
    expect(
      run([task("a", 1, 3), task("b", 5, 6)], ["b<a"], dates(1, 4)),
    ).toMatchObject({ conflicts: [] });
  });

  it("names a conflict with what the task itself waits for", () => {
    expect(
      run([task("b", 4, 6), task("a", 1, 3)], ["b<a"], dates(3, 5)),
    ).toMatchObject({ conflicts: ["b<a overlap"] });
  });

  it("keeps what is not named and changes nothing without a new date", () => {
    expect(run([task("a", 1, 3)], [], { deadline: day(5) })).toMatchObject({
      changes: { a: dates(1, 5) },
    });
    expect(run([task("a", 1, 3)], [], { planned: day(1) })).toMatchObject({
      changes: {},
    });
  });
});

describe("overlap", () => {
  const chain = [task("a", 1, 3), task("b", 4, 6), task("c", 8, 9)];
  const links = ["b<a", "c<b"];

  it("moves who overlaps behind the end, keeps the length and goes on", () => {
    expect(run(chain, links, dates(3, 5), overlap)).toEqual({
      changes: { a: dates(3, 5), b: dates(6, 8), c: dates(9, 10) },
      conflicts: [],
      followed: ["a", "b", "c"],
    });
  });

  it("stops at a gap that is wide enough", () => {
    expect(run(chain, links, dates(2, 4), overlap)).toMatchObject({
      changes: { a: dates(2, 4), b: dates(5, 7) },
    });
  });

  it("applies when only the end moves", () => {
    expect(run(chain, links, { deadline: day(4) }, overlap)).toMatchObject({
      changes: { a: dates(1, 4), b: dates(5, 7) },
    });
  });

  it("moves nobody when the task moves forward, not even who overlaps already", () => {
    expect(
      run([task("a", 5, 8), task("b", 6, 7)], ["b<a"], dates(4, 7), overlap),
    ).toEqual({
      changes: { a: dates(4, 7) },
      conflicts: ["b<a overlap"],
      followed: [],
    });
  });

  it("begins behind the last of several it waits for", () => {
    expect(
      run(
        [task("a", 1, 3), task("other", 1, 9), task("c", 4, 5)],
        ["c<a", "c<other"],
        dates(2, 4),
        overlap,
      ),
    ).toMatchObject({ changes: { a: dates(2, 4), c: dates(10, 11) } });
  });

  it("settles a task that two ways lead to behind the longer one", () => {
    const diamond = [
      task("a", 1, 2),
      task("short", 3, 3),
      task("long", 3, 6),
      task("end", 7, 8),
    ];
    const paths = ["end<short", "short<a", "long<a", "end<long"];
    expect(run(diamond, paths, dates(2, 3), overlap)).toMatchObject({
      changes: {
        a: dates(2, 3),
        short: dates(4, 4),
        long: dates(4, 7),
        end: dates(8, 9),
      },
      conflicts: [],
    });
  });

  it("ends when tasks wait for each other in a circle", () => {
    const circle = [task("a", 1, 3), task("b", 4, 5), task("c", 6, 7)];
    expect(
      run(circle, ["b<a", "c<b", "b<c", "a<c"], dates(2, 4), overlap),
    ).toMatchObject({ changes: { a: dates(2, 4) } });
    expect(
      run(circle, ["b<a", "c<b", "a<c"], dates(3, 5), overlap),
    ).toMatchObject({ changes: { b: dates(6, 7), c: dates(8, 9) } });
  });
});

describe("gap", () => {
  const chain = [task("a", 5, 7), task("b", 9, 10), task("c", 20, 21)];
  const links = ["b<a", "c<b"];

  it.each([
    ["later", 3],
    ["earlier", -4],
  ])("moves everybody by the same distance %s", (_, distance) => {
    expect(
      run(chain, links, dates(5 + distance, 7 + distance), gap),
    ).toMatchObject({
      changes: {
        a: dates(5 + distance, 7 + distance),
        b: dates(9 + distance, 10 + distance),
        c: dates(20 + distance, 21 + distance),
      },
      followed: ["a", "b", "c"],
    });
  });

  it("counts from the end, so a new begin alone moves nobody", () => {
    expect(run(chain, links, { planned: day(3) }, gap)).toMatchObject({
      changes: { a: dates(3, 7) },
    });
    expect(run(chain, links, { deadline: day(8) }, gap)).toMatchObject({
      changes: { a: dates(5, 8), b: dates(10, 11), c: dates(21, 22) },
    });
  });

  it("moves a task once however many ways lead to it", () => {
    const diamond = [
      task("a", 1, 2),
      task("b", 3, 4),
      task("c", 3, 5),
      task("d", 8, 9),
    ];
    expect(
      run(diamond, ["b<a", "c<a", "d<b", "d<c", "d<a"], dates(3, 4), gap),
    ).toMatchObject({
      changes: { b: dates(5, 6), c: dates(5, 7), d: dates(10, 11) },
    });
  });

  it("ends in a circle", () => {
    expect(run(chain, [...links, "a<c"], dates(6, 8), gap)).toMatchObject({
      changes: { a: dates(6, 8), c: dates(21, 22) },
    });
  });
});

describe("who stays", () => {
  it.each([
    ["is done", { open: false }, []],
    ["has no deadline", { deadline: null }, []],
    ["may not be edited", { editable: false }, ["b<a not_editable"]],
  ])("a task that %s, and what waits for it", (_, more, conflicts) => {
    const tasks = [task("a", 1, 3), task("b", 4, 5, more), task("c", 6, 7)];
    for (const options of [overlap, gap]) {
      const result = run(tasks, ["b<a", "c<b"], dates(3, 5), options);
      expect(result).toMatchObject({ changes: { a: dates(3, 5) }, conflicts });
      expect(result).not.toHaveProperty("changes.b");
      expect(result).not.toHaveProperty("changes.c");
    }
  });

  it("tells of one that may not be edited also when it does not overlap", () => {
    const tasks = [task("a", 5, 7), task("b", 9, 10, { editable: false })];
    expect(run(tasks, ["b<a"], dates(3, 5), gap)).toMatchObject({
      conflicts: ["b<a not_editable"],
    });
    expect(run(tasks, ["b<a"], dates(6, 8), overlap)).toMatchObject({
      conflicts: [],
    });
  });

  it("nobody follows a task that is done or loses its deadline", () => {
    const next = task("b", 4, 5);
    expect(
      run([task("a", 1, 3, { open: false }), next], ["b<a"], dates(3, 5), gap),
    ).toMatchObject({ changes: { a: dates(3, 5) }, conflicts: [] });
    expect(
      run([task("a", 1, 3), next], ["b<a"], { deadline: null }, gap),
    ).toEqual({
      changes: { a: dates(1, null) },
      conflicts: [],
      followed: [],
    });
  });

  it("a first deadline pushes who overlaps, but is no distance", () => {
    const tasks = [task("a", 1, null), task("b", 4, 5)];
    expect(run(tasks, ["b<a"], { deadline: day(4) }, gap)).toMatchObject({
      changes: { a: dates(1, 4) },
      conflicts: ["b<a overlap"],
    });
    expect(run(tasks, ["b<a"], { deadline: day(4) }, overlap)).toMatchObject({
      changes: { b: dates(5, 6) },
    });
  });
});

describe("tasks without a length", () => {
  it("a task with only a deadline begins with it and gets no planned date", () => {
    expect(
      run(
        [task("a", null, 3), task("b", null, 4)],
        ["b<a"],
        { deadline: day(4) },
        overlap,
      ),
    ).toMatchObject({ changes: { a: dates(null, 4), b: dates(null, 5) } });
  });

  it("of a milestone only the deadline counts", () => {
    const tasks = [
      task("a", 1, 3),
      task("m", 9, 5, { milestone: true }),
      task("b", 6, 7),
    ];
    expect(run(tasks, ["m<a", "b<m"], dates(3, 5), overlap)).toMatchObject({
      changes: { m: dates(9, 6), b: dates(7, 8) },
      conflicts: [],
    });
    expect(
      run([task("m", 9, 5, { milestone: true })], [], { deadline: day(4) }),
    ).toMatchObject({ changes: { m: dates(9, 4) } });
  });
});

describe("refusals", () => {
  it("a begin after the end", () => {
    expect(run([task("a", 1, 3)], [], { planned: day(4) })).toMatchObject({
      status: "invalid",
      field: "planned",
    });
    expect(
      run([task("a", 1, 3)], [], {
        planned: { at: "2027-01-05T15:00:00.000Z", timeZone: zone },
        deadline: { at: "2027-01-05T14:00:00.000Z", timeZone: zone },
      }),
    ).toMatchObject({ status: "invalid", field: "planned" });
  });

  it("a day that is no date any more", () => {
    const last = { planned: null, deadline: on("9999-12-20") };
    expect(
      run(
        [task("a", 1, 3), { ...task("b", 4, 5), ...last }],
        ["b<a"],
        dates(30, 40),
        gap,
      ),
    ).toMatchObject({ status: "invalid", field: "deadline" });
    expect(
      run([task("a", 1, 3)], [], { deadline: on("9999-12-31") }),
    ).toMatchObject({ status: "invalid" });
  });
});

describe("skipWeekends", () => {
  const skip = { skipWeekends: true };

  it("moves a day on a weekend to Monday and keeps the workdays", () => {
    // Thursday and Friday, two days later.
    expect(run([task("a", 7, 8)], [], dates(9, 10), skip)).toMatchObject({
      changes: { a: dates(11, 12) },
    });
    // Friday to Monday, one day later.
    expect(run([task("a", 8, 11)], [], dates(9, 12), skip)).toMatchObject({
      changes: { a: dates(11, 12) },
    });
  });

  it("changes only the edge that moves", () => {
    // Saturday to Tuesday, which now ends on a Sunday.
    expect(
      run([task("a", 2, 5)], [], { deadline: day(10) }, skip),
    ).toMatchObject({ changes: { a: dates(2, 11) } });
  });

  it("lets the end follow a begin that skips past it", () => {
    expect(
      run([task("a", 4, 10)], [], { planned: day(9) }, skip),
    ).toMatchObject({ changes: { a: dates(11, 11) } });
  });

  it("overlap: begins on the next workday", () => {
    expect(
      run([task("a", 6, 7), task("b", 8, 11)], ["b<a"], dates(7, 8), {
        ...overlap,
        ...skip,
      }),
    ).toMatchObject({ changes: { a: dates(7, 8), b: dates(11, 12) } });
  });

  it.each([
    // The Thursday becomes the Monday after: two workdays.
    ["later", dates(11, 11), dates(12, 13)],
    // The Thursday becomes the Friday before: four workdays.
    ["earlier", dates(1, 1), dates(4, 5)],
  ])("gap: counts the distance in workdays %s", (_, to, expected) => {
    expect(
      run([task("a", 7, 7), task("b", 8, 11)], ["b<a"], to, {
        ...gap,
        ...skip,
      }),
    ).toMatchObject({ changes: { b: expected }, conflicts: [] });
  });

  it("gap: starts from the workdays next to a weekend", () => {
    // Ends on a Sunday, the next begins on a Monday. Friday is one workday earlier than Monday.
    expect(
      run([task("a", 7, 10), task("b", 11, 12)], ["b<a"], dates(6, 7), {
        ...gap,
        ...skip,
      }),
    ).toMatchObject({ changes: { b: dates(8, 11) }, conflicts: [] });
  });

  it("does not turn an evening and a morning on one day around", () => {
    const night = task("b", null, null, {
      planned: { at: "2027-01-08T17:00:00.000Z", timeZone: zone },
      deadline: { at: "2027-01-10T09:00:00.000Z", timeZone: zone },
    });
    expect(
      run([task("a", 6, 7), night], ["b<a"], dates(7, 8), {
        ...overlap,
        ...skip,
      }),
    ).toMatchObject({
      changes: {
        b: {
          planned: { at: "2027-01-11T17:00:00.000Z", timeZone: zone },
          deadline: { at: "2027-01-12T09:00:00.000Z", timeZone: zone },
        },
      },
    });
  });

  it("agrees with counting day by day over years", () => {
    const isWorkday = (number: number) =>
      ![0, 6].includes(new Date(number * 86_400_000).getUTCDay());
    const start = dayNumber("1969-12-22");
    for (let first = start; first < start + 21; first++) {
      for (const distance of [1, 4, 5, 9, 700]) {
        const [a] = [task("a", null, null)];
        const from = { ...a!, deadline: on(dateOfDay(first)) };
        const to = first + distance;
        const result = run(
          [
            from,
            { ...task("b", null, null), deadline: on(dateOfDay(first + 3)) },
          ],
          ["b<a"],
          { deadline: on(dateOfDay(to)) },
          { ...gap, ...skip },
        );
        if (!("changes" in result)) throw new Error("refused");
        const wanted = [to, to + 1, to + 2].find(isWorkday)!;
        expect(result.changes.a!.deadline).toEqual(on(dateOfDay(wanted)));
        let count = 0;
        for (let next = first + 1; next <= wanted; next++) {
          if (isWorkday(next)) count++;
        }
        let expected = [first + 3, first + 4, first + 5].find(isWorkday)!;
        while (count > 0) if (isWorkday(++expected)) count--;
        expect(result.changes.b?.deadline ?? on(dateOfDay(first + 3))).toEqual(
          on(dateOfDay(expected)),
        );
      }
    }
  });
});

describe("times", () => {
  const at = (iso: string, timeZone = zone): TaskDate => ({
    at: iso,
    timeZone,
  });

  it("belong to the day of the account, not to that of their own zone", () => {
    // 23:30 on the 5th in New York is the 6th in Berlin.
    const late = at("2027-01-06T04:30:00.000Z", "America/New_York");
    const tasks = [task("a", null, null, { deadline: late }), task("b", 6, 7)];
    expect(run(tasks, ["b<a"], { planned: day(4) })).toMatchObject({
      conflicts: ["b<a overlap"],
    });
    expect(
      run(
        tasks,
        ["b<a"],
        { planned: day(4) },
        { timeZone: "America/New_York" },
      ),
    ).toMatchObject({ conflicts: [] });
  });

  it("keep clock and zone when they are taken along", () => {
    const tasks = [
      task("a", 4, 5),
      task("b", null, null, {
        planned: at("2027-01-06T04:30:12.345Z", "America/New_York"),
        deadline: at("2027-01-07T22:59:00.000Z"),
      }),
    ];
    expect(run(tasks, ["b<a"], dates(5, 6), gap)).toMatchObject({
      changes: {
        b: {
          planned: at("2027-01-07T04:30:12.345Z", "America/New_York"),
          deadline: at("2027-01-08T22:59:00.000Z"),
        },
      },
    });
  });

  it("keep the clock over the change to summer time", () => {
    // Berlin changes on 28 March 2027.
    expect(
      moveToDay(at("2027-03-27T08:00:00.000Z"), dayNumber("2027-03-29"), zone),
    ).toEqual(at("2027-03-29T07:00:00.000Z"));
  });

  it("fall on the wanted day where two zones change their clocks apart", () => {
    // 18:30 in New York is 00:30 in Berlin, but 23:30 between the 14th and the 28th of March.
    const evening = at("2027-03-09T23:30:00.000Z", "America/New_York");
    expect(moveToDay(evening, dayNumber("2027-03-17"), zone)).toEqual(
      at("2027-03-17T22:30:00.000Z", "America/New_York"),
    );
    // The clock in New York never shows 18:30 while it is 7 November in Berlin.
    const skipped = moveToDay(
      at("2027-11-05T22:30:00.000Z", "America/New_York"),
      dayNumber("2027-11-07"),
      zone,
    );
    expect(skipped).toEqual(at("2027-11-07T22:30:00.000Z", "America/New_York"));
  });

  it("stay as they are on their own day", () => {
    const value = at("2027-01-06T04:30:12.345Z", "America/New_York");
    expect(moveToDay(value, dayNumber("2027-01-06"), zone)).toBe(value);
  });
});

it("finds the overlaps of a whole view", () => {
  const tasks = [
    task("a", 1, 3),
    task("b", 3, 4),
    task("c", 5, 5),
    task("done", 1, 9, { open: false }),
  ];
  expect(findOverlaps(tasks, waits("b<a", "c<b", "c<done"), zone)).toEqual(
    waits("b<a"),
  );
});

it.each(["overlap", "gap"] as const)("takes 500 tasks along: %s", (rule) => {
  const ids = Array.from({ length: 501 }, (_, index) => `t${index}`);
  const tasks = ids.map((id, index) => task(id, index + 1, index + 1));
  const links = ids.slice(1).map((id, index) => `${id}<${ids[index]}`);
  const result = run(tasks, links, dates(3, 3), { rule });
  if (!("changes" in result)) throw new Error("refused");
  expect(Object.keys(result.changes)).toHaveLength(501);
  expect(result.changes.t500).toEqual(dates(503, 503));
  expect(result.conflicts).toEqual([]);
});
