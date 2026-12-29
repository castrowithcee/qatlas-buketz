import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Check, CheckButton, Segmented, Select } from "./choice";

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
    expect(html).toContain('<select name="art"');
    expect(html).not.toContain("combobox");
    expect(html).toContain('<option value="b" selected="">B</option>');
    expect(html).toMatch(/type="checkbox"[^>]*name="done"[^>]*checked=""/);
    expect(html).toMatch(
      /type="radio"[^>]*name="view"[^>]*checked=""[^>]*value="list"/,
    );
  });

  it("names a hidden label and submits from a check button", () => {
    const html = renderToStaticMarkup(
      <>
        <Select label="Rolle" hideLabel name="r" options={[]} />
        <CheckButton checked aria-label="Erledigt" />
      </>,
    );
    expect(html).toMatch(/<select[^>]*aria-label="Rolle"/);
    expect(html).toMatch(/type="submit" role="checkbox" aria-checked="true"/);
  });
});
