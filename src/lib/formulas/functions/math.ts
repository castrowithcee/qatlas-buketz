import type { Decimal } from "decimal.js";
import { fail } from "../errors";
import { NUMBER } from "../types";
import { ROOT_STEPS, SERIES_STEPS } from "../limits";
import { bitsOf } from "../run";
import { compareNumbers, decimal, inRange, ZERO } from "../values";
import { define, integer, many, number, numbers, optional } from "./define";
import { anyOfAll, sameNumber } from "./number";

/**
 * Calculated with decimal.js alone, whose results are the same in every browser and on the server
 * and whose time stays bounded, whatever the arguments are.
 */

/** A quotient that only misses a whole number by rounding, as 1/3*3, is that number. */
function snap(value: Decimal): Decimal {
  const whole = value.toDecimalPlaces(0);
  return compareNumbers(value, whole) === 0 ? whole : value;
}

/** To so many decimal places, in the direction that the rounding says. */
function roundTo(
  value: Decimal,
  places: number,
  toWhole: (quotient: Decimal) => Decimal,
) {
  const step = decimal(10).pow(-Math.max(-400, Math.min(400, places)));
  return toWhole(snap(value.div(step))).times(step);
}

const up = (value: Decimal) =>
  value.isNegative() ? value.floor() : value.ceil();
const down = (value: Decimal) => value.trunc();

const toStep = (
  value: Decimal,
  step: Decimal,
  toWhole: (quotient: Decimal) => Decimal,
) =>
  step.isZero() ? ZERO : toWhole(snap(value.div(step.abs()))).times(step.abs());

/** The next even or odd whole number away from zero. */
function awayTo(value: Decimal, rest: 0 | 1): Decimal {
  let whole = up(snap(value)).abs();
  if (!whole.mod(2).eq(rest)) whole = whole.plus(1);
  return value.isNegative() ? whole.negated() : whole;
}

const positive = (value: Decimal) => {
  if (value.gt(0)) return value;
  return fail(
    "invalid_argument",
    "Hier wird eine Zahl größer als 0 gebraucht",
    0,
  );
};

/** Of numbers of all arguments, which keep their format. */
const ofAll = (call: Parameters<typeof anyOfAll>[0]) => {
  const type = anyOfAll(call);
  return type.kind === "blank" ? NUMBER : type;
};

const stepped = (
  name: "CEILING" | "FLOOR",
  direction: string,
  result: string,
  keywords: string[],
) =>
  define({
    name,
    group: "Zahl",
    syntax: `${name}(zahl, schritt)`,
    description: `Rundet ${direction} auf ein Vielfaches des Schritts, ohne Angabe auf eine ganze Zahl.`,
    examples: [[`${name}({Preis}, 5)`, result]],
    keywords,
    params: [number, optional(number)],
    result: sameNumber,
    run: (_, value, step = decimal(1)) =>
      toStep(value, step, (quotient) =>
        name === "CEILING" ? quotient.ceil() : quotient.floor(),
      ),
  });

const directed = (
  name: "ROUNDUP" | "ROUNDDOWN",
  direction: string,
  result: string,
  keywords: string[],
) =>
  define({
    name,
    group: "Zahl",
    syntax: `${name}(zahl, stellen)`,
    description: `Rundet ${direction} auf so viele Nachkommastellen.`,
    examples: [[`${name}(-2.345, 2)`, result]],
    keywords,
    params: [number, optional(integer)],
    result: sameNumber,
    run: (_, value, places = 0) =>
      roundTo(value, places, name === "ROUNDUP" ? up : down),
  });

const parity = (name: "EVEN" | "ODD", word: string, result: string) =>
  define({
    name,
    group: "Zahl",
    syntax: `${name}(zahl)`,
    description: `Rundet von 0 weg auf die nächste ${word} ganze Zahl.`,
    examples: [[`${name}(2.1)`, result]],
    keywords: [word, name === "EVEN" ? "gerade" : "ungerade"],
    params: [number],
    result: sameNumber,
    run: (_, value) => awayTo(value, name === "EVEN" ? 0 : 1),
  });

export const mathFunctions = [
  define({
    name: "ABS",
    group: "Zahl",
    syntax: "ABS(zahl)",
    description: "Die Zahl ohne Vorzeichen.",
    examples: [["ABS(3 - {Bestand})", "5"]],
    keywords: ["betrag", "absolutwert", "vorzeichen"],
    params: [number],
    result: sameNumber,
    run: (_, value) => value.abs(),
  }),
  define({
    name: "AVERAGE",
    group: "Zahl",
    syntax: "AVERAGE(zahl, …)",
    description: "Der Durchschnitt der Zahlen, leere Werte zählen nicht.",
    examples: [["AVERAGE({Bestellungen.Betrag})", "75,00\u00a0€"]],
    keywords: ["mittelwert", "durchschnitt", "schnitt"],
    params: [many(numbers)],
    result: ofAll,
    run(run, parts) {
      const all = parts.flat();
      run.spend(all.length);
      if (all.length === 0) return null;
      return all.reduce((sum, value) => sum.plus(value), ZERO).div(all.length);
    },
  }),
  define({
    name: "MEDIAN",
    group: "Zahl",
    syntax: "MEDIAN(zahl, …)",
    description: "Die mittlere Zahl, wenn man alle der Größe nach ordnet.",
    examples: [["MEDIAN(1, 9, 4)", "4"]],
    keywords: ["median", "mitte", "zentralwert"],
    params: [many(numbers)],
    result: ofAll,
    run(run, parts) {
      const all = parts.flat();
      run.spend(all.length * bitsOf(all.length));
      if (all.length === 0) return null;
      all.sort((a, b) => a.comparedTo(b));
      const middle = Math.floor(all.length / 2);
      return all.length % 2 === 1
        ? all[middle]!
        : all[middle - 1]!.plus(all[middle]!).div(2);
    },
  }),
  define({
    name: "PRODUCT",
    group: "Zahl",
    syntax: "PRODUCT(zahl, …)",
    description: "Multipliziert alle Zahlen miteinander.",
    examples: [["PRODUCT({Bestand}, {Preis})", "100,00\u00a0€"]],
    keywords: ["produkt", "malnehmen", "multiplizieren"],
    params: [many(numbers)],
    result: ofAll,
    run(run, parts) {
      const all = parts.flat();
      run.spend(all.length);
      if (all.length === 0) return null;
      return all.reduce((product, value) => inRange(product.times(value)));
    },
  }),
  stepped("CEILING", "nach oben", "15,00\u00a0€", ["obergrenze"]),
  stepped("FLOOR", "nach unten", "10,00\u00a0€", ["untergrenze"]),
  directed("ROUNDUP", "von 0 weg", "-2,35", ["aufrunden"]),
  directed("ROUNDDOWN", "zur 0 hin", "-2,34", ["abrunden"]),
  define({
    name: "INT",
    group: "Zahl",
    syntax: "INT(zahl)",
    description: "Die größte ganze Zahl, die nicht über der Zahl liegt.",
    examples: [["INT(-2.5)", "-3"]],
    keywords: ["ganzzahl", "abschneiden"],
    params: [number],
    result: sameNumber,
    run: (_, value) => snap(value).floor(),
  }),
  parity("EVEN", "gerade", "4"),
  parity("ODD", "ungerade", "3"),
  define({
    name: "MOD",
    group: "Zahl",
    syntax: "MOD(zahl, teiler)",
    description: "Der Rest beim Teilen, mit dem Vorzeichen des Teilers.",
    examples: [["MOD({Bestand}, 3)", "2"]],
    keywords: ["rest", "modulo", "teilen"],
    params: [number, number],
    result: sameNumber,
    run(_, value, divisor) {
      if (divisor.isZero()) {
        fail("division_by_zero", "Durch 0 lässt sich nicht teilen", 1);
      }
      const rest = value.mod(divisor);
      return rest.isZero() || rest.isNegative() === divisor.isNegative()
        ? rest
        : rest.plus(divisor);
    },
  }),
  define({
    name: "POWER",
    group: "Zahl",
    syntax: "POWER(basis, exponent)",
    description: "Die Basis so oft mit sich selbst multipliziert.",
    examples: [["POWER(1.1, 2)", "1,21"]],
    keywords: ["potenz", "hoch", "quadrat"],
    params: [number, number],
    result: NUMBER,
    run(run, base, exponent) {
      run.spend(
        exponent.isInteger() && exponent.abs().lte(Number.MAX_SAFE_INTEGER)
          ? 2 * bitsOf(Math.abs(exponent.toNumber()))
          : SERIES_STEPS,
      );
      if (base.isZero() && exponent.isNegative() && !exponent.isZero()) {
        fail("division_by_zero", "Durch 0 lässt sich nicht teilen");
      }
      const power = base.pow(exponent);
      if (power.isNaN()) {
        fail("invalid_argument", "Diese Potenz ergibt keine Zahl");
      }
      return inRange(power);
    },
  }),
  define({
    name: "SQRT",
    group: "Zahl",
    syntax: "SQRT(zahl)",
    description: "Die Quadratwurzel.",
    examples: [["SQRT(16)", "4"]],
    keywords: ["wurzel", "quadratwurzel"],
    params: [number],
    result: NUMBER,
    run(run, value) {
      run.spend(ROOT_STEPS);
      if (value.isNegative() && !value.isZero()) {
        fail(
          "invalid_argument",
          "Aus negativen Zahlen gibt es keine Wurzel",
          0,
        );
      }
      return value.sqrt();
    },
  }),
  define({
    name: "EXP",
    group: "Zahl",
    syntax: "EXP(zahl)",
    description: "Die eulersche Zahl hoch der angegebenen Zahl.",
    examples: [["ROUND(EXP(1), 4)", "2,7183"]],
    keywords: ["exponentialfunktion", "eulersche zahl"],
    params: [number],
    result: NUMBER,
    run(run, value) {
      run.spend(SERIES_STEPS);
      return inRange(value.exp());
    },
  }),
  define({
    name: "LOG",
    group: "Zahl",
    syntax: "LOG(zahl, basis)",
    description: "Der Logarithmus zur Basis, ohne Angabe zur Basis 10.",
    examples: [["LOG(1000)", "3"]],
    keywords: ["logarithmus", "zehnerlogarithmus"],
    params: [number, optional(number)],
    result: NUMBER,
    run(run, value, base = decimal(10)) {
      run.spend(2 * SERIES_STEPS);
      positive(value);
      if (!base.gt(0) || base.eq(1)) {
        fail(
          "invalid_argument",
          "Die Basis muss größer als 0 und darf nicht 1 sein",
          1,
        );
      }
      return snap(value.ln().div(base.ln()));
    },
  }),
  define({
    name: "LN",
    group: "Zahl",
    syntax: "LN(zahl)",
    description: "Der natürliche Logarithmus.",
    examples: [["ROUND(LN(10), 4)", "2,3026"]],
    keywords: ["logarithmus", "natürlich"],
    params: [number],
    result: NUMBER,
    run(run, value) {
      run.spend(SERIES_STEPS);
      return positive(value).ln();
    },
  }),
  define({
    name: "SIGN",
    group: "Zahl",
    syntax: "SIGN(zahl)",
    description: "Das Vorzeichen als -1, 0 oder 1.",
    examples: [["SIGN(3 - {Bestand})", "-1"]],
    keywords: ["vorzeichen", "positiv", "negativ"],
    params: [number],
    result: NUMBER,
    run: (_, value) =>
      decimal(value.isZero() ? 0 : value.isNegative() ? -1 : 1),
  }),
  define({
    name: "PI",
    group: "Zahl",
    syntax: "PI()",
    description: "Die Kreiszahl Pi.",
    examples: [["ROUND(PI(), 4)", "3,1416"]],
    keywords: ["kreiszahl", "kreis"],
    params: [],
    result: NUMBER,
    run: () => decimal("3.14159265358979323846264338327950"),
  }),
];
