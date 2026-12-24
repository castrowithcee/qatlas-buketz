import { expect, it } from "vitest";
import { conversionRefusalText } from "./base-conversion-text";

it("tells why a type does not change, and what it could be instead", () => {
  expect(
    conversionRefusalText({
      status: "not_convertible",
      targets: ["text", "single_select"],
    }),
  ).toBe(
    "Dieses Feld lässt sich nur in diese Typen umwandeln: Text und Einfachauswahl.",
  );
  expect(
    conversionRefusalText({ status: "not_convertible", targets: [] }),
  ).toBe(
    "Dieser Typ lässt sich nicht umwandeln. Lege dafür ein neues Feld an.",
  );
  expect(
    conversionRefusalText({ status: "too_many_options", limit: 1000 }),
  ).toBe("Dafür bräuchte das Feld mehr als 1.000 Optionen.");
  expect(
    conversionRefusalText({ status: "unconfirmed", notConvertible: 1 }),
  ).toContain("lässt sich 1 Wert nicht umwandeln");
});
