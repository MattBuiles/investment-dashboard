import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "./portfolio";

const { send, findOwner } = vi.hoisted(() => ({ send: vi.fn(), findOwner: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function () {
    return { emails: { send } };
  }),
}));
vi.mock("@/lib/env", () => ({
  getResendApiKey: () => "re_test",
  getFeedbackFromAddress: () => "app <app@example.com>",
}));
vi.mock("@/lib/notion-patrimonio", () => ({ findOwner }));

import { dueReminders, sendCdtReminders } from "./cdt-reminders";

const cdt = (over: Partial<Account> = {}): Account =>
  ({
    id: "a",
    kind: "cdt",
    name: "CDT prueba",
    institution: "Banco",
    currency: "COP",
    principal: 1_000_000,
    interest_rate: 0.1,
    term_months: 12,
    start_date: "2026-03-29",
    maturity_date: "2027-03-29",
    metadata: {},
    created_at: "2026-03-29",
    ...over,
  }) as Account;

describe("dueReminders", () => {
  it.each([
    ["2027-02-27", 30],
    ["2027-03-22", 7],
    ["2027-03-28", 1],
  ])("on %s it is due, %i days before maturity", (today, days) => {
    expect(dueReminders([cdt()], today).map((r) => r.key)).toEqual([`cdt-a-2027-03-29-${days}`]);
  });

  it.each(["2027-02-26", "2027-02-28", "2027-03-29", "2027-03-30"])("on %s nothing is due", (today) => {
    expect(dueReminders([cdt()], today)).toEqual([]);
  });

  it("skips other accounts and CDTs with no maturity date", () => {
    const accounts = [cdt({ kind: "custom" }), cdt({ maturity_date: null })];
    expect(dueReminders(accounts, "2027-03-28")).toEqual([]);
  });

  it("shows the payout net of withholding tax", () => {
    const [r] = dueReminders([cdt()], "2027-03-28");
    expect(r!.subject).toBe("Tu CDT CDT prueba vence mañana");
    expect(r!.text).toContain("1,096,000");
  });
});

describe("sendCdtReminders", () => {
  const admin = (data: Account[]) => {
    const second = { eq: vi.fn().mockResolvedValue({ data, error: null }) };
    const first = { eq: vi.fn().mockReturnValue(second) };
    return { from: () => ({ select: () => first }) } as never;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // 20:00 on March 28 in Bogota, already March 29 in UTC.
    vi.setSystemTime(new Date("2027-03-29T01:00:00Z"));
    vi.stubEnv("OWNER_EMAIL", "owner@example.com");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    findOwner.mockResolvedValue({ id: "u", email: "owner@example.com" });
    send.mockReset().mockResolvedValue({ data: { id: "m" }, error: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("emails only the owner, by Bogota date, with a key that stops duplicates", async () => {
    expect(await sendCdtReminders(admin([cdt()]))).toBe("sent 1");
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: ["owner@example.com"] }),
      { idempotencyKey: "cdt-a-2027-03-29-1" }
    );
  });

  it("tries every CDT, then reports the ones that failed", async () => {
    send.mockResolvedValueOnce({ data: null, error: { message: "nope" } });
    await expect(sendCdtReminders(admin([cdt(), cdt({ id: "b" })]))).rejects.toThrow("Resend: nope");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("stays off without a Resend key", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await sendCdtReminders(admin([cdt()]))).toBe("off");
    expect(send).not.toHaveBeenCalled();
  });
});
