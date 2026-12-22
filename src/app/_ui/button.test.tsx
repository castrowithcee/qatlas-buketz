import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";
import { Field, Notice, SubmitButton } from "./form";

describe("buttons and form parts", () => {
  it("does not submit unless asked to", () => {
    expect(renderToStaticMarkup(<Button>Los</Button>)).toContain(
      'type="button"',
    );
    const submit = renderToStaticMarkup(
      <SubmitButton busy>Speichern</SubmitButton>,
    );
    expect(submit).toContain('type="submit"');
    expect(submit).toContain('disabled=""');
  });

  it("names an icon button and hides the icon", () => {
    const html = renderToStaticMarkup(<Button icon="close" label="Zu" />);
    expect(html).toContain('aria-label="Zu"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("keeps the field a native input and marks an error beyond colour", () => {
    expect(
      renderToStaticMarkup(<Field label="Name" name="name" required />),
    ).toMatch(/<input[^>]*name="name"/);
    const error = renderToStaticMarkup(<Notice tone="error">Nein</Notice>);
    expect(error).toContain('role="alert"');
    expect(error).toContain("<svg");
    expect(renderToStaticMarkup(<Notice>Ja</Notice>)).toContain(
      'role="status"',
    );
  });
});
