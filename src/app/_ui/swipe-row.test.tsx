// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useContext } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Menu, type MenuItem } from "./menu";
import {
  leftOffset,
  removalWord,
  rightOffset,
  RowPulled,
  RowSwipe,
  staysOpen,
  type SwipeAction,
} from "./swipe-row";

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
let media: string[];
beforeEach(() => {
  media = ["(width < 48rem)"];
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: media.includes(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("how far a row goes", () => {
  it("follows to the right, and slowly behind the threshold", () => {
    expect(rightOffset(-10)).toBe(0);
    expect(rightOffset(100)).toBe(100);
    expect(rightOffset(150)).toBe(120);
  });
  it("follows to the left up to its buttons, and slowly behind them", () => {
    expect(leftOffset(10, 152)).toBe(0);
    expect(leftOffset(-100, 152)).toBe(-100);
    expect(leftOffset(-192, 152)).toBe(-162);
  });
  it("stays open from nearly half of the buttons on, or after a quick swipe", () => {
    expect(staysOpen({ dx: -68, vx: 0 }, 152)).toBe(false);
    expect(staysOpen({ dx: -69, vx: 0 }, 152)).toBe(true);
    expect(staysOpen({ dx: -20, vx: -0.7 }, 152)).toBe(true);
    expect(staysOpen({ dx: 5, vx: -0.7 }, 152)).toBe(false);
  });
  it("names the button that removes after its item", () => {
    expect(removalWord("Löschen")).toBe("Löschen");
    expect(removalWord("Aus der Gruppe entfernen…")).toBe("Entfernen");
  });
});

const items: MenuItem[] = [
  { id: "open", label: "Öffnen" },
  { id: "delete", label: "Löschen", danger: true },
];
const run = vi.fn();
const onSelect = vi.fn();
beforeEach(() => {
  run.mockReset();
  onSelect.mockReset();
});

/** Fills itself on its first use. */
function LazyMenu() {
  const isPulled = useContext(RowPulled);
  return (
    <Menu label="Aktionen" items={isPulled ? items : []} onSelect={onSelect} />
  );
}

const check: SwipeAction = { icon: "check", label: "Erledigt", run };

function show(right: SwipeAction | undefined, menu = <LazyMenu />) {
  render(
    <ul>
      <li>
        <a href="#x">Aufgabe</a>
        <RowSwipe right={right}>{menu}</RowSwipe>
      </li>
      <li>Andere</li>
    </ul>,
  );
  return screen.getByRole("link").parentElement!;
}
const link = () => screen.getByRole("link");
const touch = (clientX: number, clientY = 0) => ({ clientX, clientY });
/** Comes down at 200 and goes the way in two steps. */
function pull(by: number, on: Element = link()) {
  fireEvent.touchStart(on, { touches: [touch(200)] });
  fireEvent.touchMove(on, { touches: [touch(200 + Math.sign(by) * 10)] });
  fireEvent.touchMove(on, { touches: [touch(200 + by)] });
}
const lift = (on: Element = link()) => fireEvent.touchEnd(on, { touches: [] });
const layer = () => document.querySelector("[data-swipe-layer]");
const button = (text: string) =>
  [...layer()!.querySelectorAll("button")].find(
    (one) => one.textContent === text,
  )!;
const settle = () => act(() => vi.runAllTimers());

describe("RowSwipe", () => {
  it("says what it does before, and does it when the finger is lifted", () => {
    const row = show(check);
    pull(100);
    expect(layer()!.textContent).toBe("Erledigt");
    expect(layer()!.hasAttribute("data-ready")).toBe(true);
    expect(row.style.transform).toBe("translateX(100px)");
    expect(run).not.toHaveBeenCalled();
    lift();
    expect(run).toHaveBeenCalledOnce();
    settle();
    expect(row.style.transform).toBe("");
    expect(row.parentElement!.style.overflowX).toBe("");
    expect(layer()).toBeNull();
  });

  it("does nothing before the threshold and when it is broken off", () => {
    const row = show(check);
    pull(87);
    expect(layer()!.hasAttribute("data-ready")).toBe(false);
    lift();
    pull(120);
    fireEvent.touchCancel(link());
    settle();
    expect(run).not.toHaveBeenCalled();
    expect(row.style.transform).toBe("");
  });

  it("offers only what there is", () => {
    show(undefined, <></>);
    pull(100);
    expect(layer()).toBeNull();
    lift();
    pull(-100);
    expect(layer()).toBeNull();
  });

  it("shows its buttons, which use the menu", () => {
    const row = show(undefined);
    pull(-152);
    lift();
    expect(row.style.transform).toBe("translateX(-152px)");
    const opened = vi.fn();
    screen
      .getByRole("button", { name: "Aktionen" })
      .addEventListener("click", opened);
    fireEvent.click(button("Mehr"));
    settle();
    expect(opened).toHaveBeenCalledOnce();
    expect(layer()).toBeNull();

    pull(-152);
    lift();
    fireEvent.click(button("Löschen"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("delete");
  });

  it("has no button to remove without such an item", () => {
    const row = show(
      undefined,
      <Menu label="Aktionen" items={items.slice(0, 1)} onSelect={onSelect} />,
    );
    pull(-76);
    lift();
    expect(row.style.transform).toBe("translateX(-76px)");
    expect(layer()!.textContent).toBe("Mehr");
  });

  it("is hidden from screen readers and the keyboard", () => {
    show(undefined);
    pull(-152);
    lift();
    expect(layer()!.getAttribute("aria-hidden")).toBe("true");
    expect(button("Mehr").tabIndex).toBe(-1);
  });

  it("closes with the next touch, which opens nothing", () => {
    const row = show(undefined);
    pull(-152);
    lift();
    fireEvent.touchStart(link(), { touches: [touch(50)] });
    expect(lift()).toBe(false);
    settle();
    expect(row.style.transform).toBe("");
    fireEvent.touchStart(link(), { touches: [touch(50)] });
    expect(lift()).toBe(true);
  });

  it("leaves nothing behind when it goes while it is open", () => {
    const list = (menu: boolean) => (
      <ul>
        <li>
          <a href="#x">Aufgabe</a>
          {menu && (
            <RowSwipe>
              <LazyMenu />
            </RowSwipe>
          )}
        </li>
      </ul>
    );
    const { rerender } = render(list(true));
    pull(-152);
    lift();
    rerender(list(false));
    expect(link().parentElement!.style.transform).toBe("");
    expect(layer()).toBeNull();
  });

  it("moves without a transition when less motion is wanted", () => {
    const row = show(undefined);
    pull(-152);
    lift();
    expect(row.style.transition).toContain("transform");
    settle();
    media.push("(prefers-reduced-motion: reduce)");
    pull(-152);
    lift();
    expect(row.style.transition).toBe("");
  });

  it("is only there on a phone", () => {
    media = [];
    show(check);
    pull(100);
    expect(layer()).toBeNull();
  });
});
