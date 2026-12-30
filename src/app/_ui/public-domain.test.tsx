// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicDomain } from "@/lib/shares";
import { PublicDomainSettings } from "./public-domain";
import {
  checkDomainAction,
  loadDomainAction,
  removeDomainAction,
  setDomainAction,
  type DomainAnswer,
} from "./public-domain-actions";

vi.mock("./public-domain-actions", () => ({
  checkDomainAction: vi.fn(),
  loadDomainAction: vi.fn(),
  removeDomainAction: vi.fn(),
  setDomainAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const domain = (more: Partial<PublicDomain> = {}): PublicDomain => ({
  hostname: "hilfe.firma.test",
  record: { name: "_qatlas-one.hilfe.firma.test", value: "proof-value" },
  state: "pending",
  verifiedAt: null,
  lostAt: null,
  servedUntil: null,
  checkedAt: null,
  ...more,
});
const info = (more: Partial<DomainAnswer> = {}): DomainAnswer => ({
  tone: "info",
  message: "",
  ...more,
});

function Harness({ resting }: { resting?: boolean }) {
  const [value, setValue] = useState<PublicDomain | null>();
  return (
    <PublicDomainSettings
      teamspaceId="t"
      domain={value}
      onChange={setValue}
      resting={resting}
    />
  );
}
async function show(value: PublicDomain | null, resting?: boolean) {
  vi.mocked(loadDomainAction).mockResolvedValue(info({ domain: value }));
  await act(async () => {
    render(<Harness resting={resting} />);
  });
}
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const enter = (value: string) =>
  fireEvent.change(screen.getByLabelText("Eigene Domain"), {
    target: { value },
  });

describe("the domain of a public teamspace", () => {
  it("is entered and then shows the record to set", async () => {
    await show(null);
    screen.getByText(
      "Mit eigener Domain erscheinen die Seiten unter eurer Adresse.",
    );
    vi.mocked(setDomainAction).mockResolvedValue(
      info({ message: "Gespeichert.", domain: domain() }),
    );
    enter(" hilfe.firma.test ");
    await press("Eintragen");
    expect(setDomainAction).toHaveBeenCalledWith({
      teamspaceId: "t",
      hostname: "hilfe.firma.test",
    });
    screen.getByText(/Wartet auf den Eintrag im DNS/);
    screen.getByText("_qatlas-one.hilfe.firma.test");
    screen.getByText("proof-value");
  });

  it.each([
    "Das ist kein gültiger Domainname.",
    "Das ist die Domain dieser Instanz.",
    "Diese Domain ist schon bei einer anderen Freigabe bestätigt.",
  ])("keeps the input when it is refused: %s", async (message) => {
    await show(null);
    vi.mocked(setDomainAction).mockResolvedValue({
      tone: "error",
      message,
      domain: null,
    });
    enter("x.test");
    await press("Eintragen");
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(document.activeElement).toBe(screen.getByLabelText("Eigene Domain"));
  });

  it.each([
    "Der Nameserver antwortet nicht. Versuche es später erneut.",
    "Zu viele Prüfungen. Versuche es in 30 Sekunden erneut.",
  ])("says why a check did not work: %s", async (message) => {
    await show(domain());
    vi.mocked(checkDomainAction).mockResolvedValue({ tone: "error", message });
    await press("Jetzt prüfen");
    expect(screen.getByRole("alert").textContent).toContain(message);
    screen.getByText(/Wartet auf den Eintrag/);
  });

  it("names each state", async () => {
    await show(domain({ state: "verified" }));
    screen.getByText(/Die eigene Domain ist verbunden/);
    expect(screen.queryByText("proof-value")).toBeNull();
    cleanup();
    await show(
      domain({ state: "lost", servedUntil: "2027-01-02T12:00:00.000Z" }),
    );
    screen.getByText(/wird noch bis 02\.01\.2027 ausgeliefert/);
    screen.getByText("proof-value");
    cleanup();
    await show(domain({ state: "ended" }));
    screen.getByText(/die Auslieferung ist beendet/);
  });

  it("asks before it removes a domain that is served", async () => {
    await show(domain({ state: "verified" }));
    vi.mocked(removeDomainAction).mockResolvedValue(info({ domain: null }));
    await press("Domain entfernen");
    expect(removeDomainAction).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { hidden: true });
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: "Domain entfernen",
          hidden: true,
        }),
      );
    });
    expect(removeDomainAction).toHaveBeenCalledWith("t");
    screen.getByLabelText("Eigene Domain");
  });

  it("removes a domain that was never served at once", async () => {
    await show(domain());
    vi.mocked(removeDomainAction).mockResolvedValue(info({ domain: null }));
    await press("Domain entfernen");
    expect(removeDomainAction).toHaveBeenCalledWith("t");
  });

  it("is changed from the old name, and asks while it is served", async () => {
    await show(domain({ state: "verified" }));
    await press("Domain ändern");
    enter("neu.firma.test");
    await press("Speichern");
    screen.getByText(/Unter hilfe\.firma\.test ist dann sofort/);
    expect(setDomainAction).not.toHaveBeenCalled();
  });

  it("is only named while public shares rest", async () => {
    await show(domain({ state: "verified" }), true);
    screen.getByText(/hilfe\.firma\.test ruht/);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
