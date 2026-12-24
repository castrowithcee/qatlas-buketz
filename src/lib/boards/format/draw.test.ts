import { describe, expect, it } from "vitest";
import { BoardDocument } from "./document";
import { draw, type DrawInput } from "./draw";
import { outlineOf } from "./outline";
import { BoardView, viewOf } from "./view";

function run(board: BoardDocument, input: DrawInput) {
  const result = draw(new BoardView(board, board.ids()), input);
  if (!result.ok) throw new Error(`${result.error} ${result.at}`);
  board.edit(result.patches);
  return result.refs;
}

const flow: DrawInput = {
  add: [
    { type: "arrow", from: "start", to: "check", text: "then" },
    { type: "ellipse", ref: "start", text: "Start", x: 0, y: 0 },
    { type: "diamond", ref: "check", text: "OK?", x: 400, y: 0 },
    { type: "rectangle", ref: "end", text: "Done", x: 400, y: 300 },
    { type: "arrow", from: "check", to: "end" },
  ],
};

describe("draw", () => {
  it("draws a flow chart with bindings that fit", () => {
    const board = BoardDocument.create();
    const refs = run(board, flow);
    const view = viewOf(board.all());
    expect(view).toHaveLength(9);
    const byId = new Map(view.map((element) => [element.id, element]));
    for (const element of view) {
      for (const bound of (element.boundElements ?? []) as { id: string }[]) {
        expect(byId.has(bound.id)).toBe(true);
      }
    }
    const outline = outlineOf(view);
    expect(outline).toHaveLength(5);
    expect(outline.map((e) => e.text)).toEqual([
      "then",
      "Start",
      "OK?",
      "Done",
      undefined,
    ]);
    expect(outline[0]).toMatchObject({ from: refs.start, to: refs.check });
    // The arrow runs between the edges of the two shapes.
    const [arrow] = outline;
    expect(arrow!.x).toBeGreaterThanOrEqual(160);
    expect(arrow!.x + arrow!.width).toBeLessThanOrEqual(400);
  });

  it("takes the label and the arrows along with a shape", () => {
    const board = BoardDocument.create();
    const refs = run(board, flow);
    run(board, { change: [{ id: refs.check!, x: 600, text: "Sure?" }] });
    const outline = outlineOf(viewOf(board.all()));
    const check = outline.find((e) => e.id === refs.check)!;
    expect(check).toMatchObject({ x: 600, text: "Sure?" });
    const [first] = outline;
    expect(first!.x + first!.width).toBeGreaterThan(560);
    const label = viewOf(board.all()).find(
      (e) => e.containerId === refs.check,
    )!;
    expect(label.x as number).toBeGreaterThan(600);
  });

  it("deletes the label with its shape and unbinds the arrows", () => {
    const board = BoardDocument.create();
    const refs = run(board, flow);
    run(board, { remove: [refs.check!] });
    const view = viewOf(board.all());
    expect(view).toHaveLength(7);
    expect(outlineOf(view).filter((e) => e.from || e.to)).toHaveLength(2);
    expect(board.all().some((e) => e.containerId === refs.check)).toBe(false);
  });

  it("changes only the fields that are named", () => {
    const board = BoardDocument.create();
    const refs = run(board, { add: [{ type: "rectangle", ref: "a" }] });
    const view = new BoardView(board, board.ids());
    const result = draw(view, {
      change: [{ id: refs.a!, strokeColor: "#ff0000" }],
    });
    expect(result).toMatchObject({
      patches: [{ id: refs.a, set: { strokeColor: "#ff0000" } }],
    });
  });

  it("refuses what it does not understand", () => {
    const view = new BoardView(BoardDocument.create());
    const errorOf = (input: unknown) => {
      const result = draw(view, input);
      return result.ok ? "ok" : result.error;
    };
    expect(errorOf({ add: [{ type: "embeddable" }] })).toBe("invalid_input");
    expect(errorOf({ add: [{ type: "rectangle", x: NaN }] })).toBe(
      "invalid_input",
    );
    expect(errorOf({ add: [{ type: "arrow", from: "no", to: "no" }] })).toBe(
      "unknown_element",
    );
    expect(errorOf({ change: [{ id: "no" }] })).toBe("unknown_element");
    expect(errorOf({ add: Array(501).fill({ type: "rectangle" }) })).toBe(
      "too_many_elements",
    );
  });

  it("needs a place for an end without a shape", () => {
    const board = BoardDocument.create();
    const refs = run(board, {
      add: [{ type: "rectangle", ref: "a", x: 0, y: 0 }],
    });
    const view = new BoardView(board, board.ids());
    expect(
      draw(view, { add: [{ type: "arrow", from: refs.a! }] }),
    ).toMatchObject({ error: "invalid_input", at: "x" });
    run(board, { add: [{ type: "arrow", from: refs.a!, x: 500, y: 40 }] });
    const arrow = outlineOf(viewOf(board.all()))[1]!;
    expect(arrow.x + arrow.width).toBe(500);
  });

  it("removes a script link", () => {
    const board = BoardDocument.create();
    run(board, { add: [{ type: "rectangle", link: "javascript:alert(1)" }] });
    expect(board.all()[0]!.link).toBeNull();
  });
});
