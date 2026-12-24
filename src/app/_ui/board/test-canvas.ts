/** For whoever asks the context for it: any will do. */
let canvas: HTMLCanvasElement | undefined;

/** As much of a canvas and of fonts as Excalidraw needs to run in happy-dom. Nothing is drawn. */
const context: object = new Proxy({} as Record<string | symbol, unknown>, {
  get(target, name) {
    if (name in target) return target[name];
    if (name === "canvas") {
      return (canvas ??= document.createElement("canvas"));
    }
    if (name === "measureText") {
      return (text: string) => ({ width: text.length * 8 });
    }
    return () => ({ addColorStop() {} });
  },
});

class FakeFontFace {
  status = "loaded";
  unicodeRange = "U+0-10FFFF";
  constructor(readonly family: string) {}
  load() {
    return Promise.resolve(this);
  }
}

class FakePath {
  addPath() {}
  moveTo() {}
  lineTo() {}
  rect() {}
}

export function fakeCanvas() {
  Object.assign(HTMLCanvasElement.prototype, { getContext: () => context });
  Object.assign(globalThis, {
    Path2D: FakePath,
    FontFace: FakeFontFace,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      add() {},
      delete() {},
      has: () => true,
      check: () => true,
      load: async () => [],
      ready: Promise.resolve(),
      [Symbol.iterator]: () => [].values(),
    }),
  });
}
