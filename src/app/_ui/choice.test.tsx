import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Check, Segmented, Select } from "./choice";

describe("choice", () => {
  it("renders native named form elements with their value", () => {
    const html = renderToStaticMarkup(
      <>
        <Select
          label="Art"
          name="art"
          empty="Leer"
          defaultValue="b"
          options={[{ id: "b", name: "B" }]}
        />
        <Check name="done" defaultChecked>
          Erledigt
        </Check>
        <Segmented
          label="Ansicht"
          name="view"
          defaultValue="list"
          options={[{ id: "list", label: "Liste" }]}
        />
      </>,
    );
    expect(html).toContain('<select class="');
    expect(html).toContain('<option value="b" selected="">B</option>');
    expect(html).toMatch(/type="checkbox"[^>]*name="done"[^>]*checked=""/);
    expect(html).toMatch(
      /type="radio"[^>]*name="view"[^>]*checked=""[^>]*value="list"/,
    );
  });
});
