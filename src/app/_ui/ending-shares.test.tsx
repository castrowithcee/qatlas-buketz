// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { PageShare } from "@/lib/shares";
import { EndingSharesNote, seenShares } from "./ending-shares";

const address = (name: string) => `${name}@qatlas-one.test`;

afterEach(cleanup);

const share = (id: string, version = 1): PageShare => ({
  id,
  version,
  page: { id: "s", title: "Angebot" },
  holder: {
    kind: "invitation",
    email: address("neu"),
    expiresAt: "2026-01-02T00:00:00.000Z",
    expired: false,
  },
  role: { id: "r", name: "Leser" },
  subpages: false,
});

it("names the shares to who manages them and only counts them for others", () => {
  const { container, rerender } = render(
    <EndingSharesNote total={0} shares={[]} />,
  );
  expect(container.textContent).toBe("");
  rerender(<EndingSharesNote total={2} shares={[]} />);
  expect(container.textContent).toMatch(/^2 Freigaben .* enden dadurch\.$/);
  rerender(<EndingSharesNote total={1} shares={[share("a")]} />);
  expect(
    screen.getByRole("list", { name: "Freigaben enden" }).textContent,
  ).toBe(`${address("neu")} (Leser) an „Angebot“`);
});

it("tells another share and another state of it from what was shown", () => {
  const seen = (...shares: PageShare[]) =>
    JSON.stringify(seenShares({ total: shares.length, shares }));
  expect(seen(share("a"), share("b"))).toBe(seen(share("b"), share("a")));
  expect(seen(share("a"))).not.toBe(seen(share("b")));
  expect(seen(share("a"))).not.toBe(seen(share("a", 2)));
});
