import { describe, expect, it } from "vitest";
import { clientIp, NO_TRUSTED_IP } from "@/lib/rate-limit";

const from = (value?: string) =>
  clientIp(
    new Headers(value === undefined ? {} : { "x-forwarded-for": value }),
  );

describe("clientIp", () => {
  it("trusts a single forwarded address only", () => {
    expect(from("203.0.113.7")).toBe("203.0.113.7");
    expect(from(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(from()).toBe(NO_TRUSTED_IP);
    expect(from("")).toBe(NO_TRUSTED_IP);
    expect(from("198.51.100.1, 203.0.113.7")).toBe(NO_TRUSTED_IP);
    expect(from("not-an-ip")).toBe(NO_TRUSTED_IP);
  });

  it("groups IPv6 by /64 and unwraps mapped IPv4", () => {
    expect(from("2001:db8:1:2:3:4:5:6")).toBe("2001:0db8:0001:0002::/64");
    expect(from("2001:DB8:1:2::9")).toBe("2001:0db8:0001:0002::/64");
    expect(from("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
    expect(from("::1")).toBe("0000:0000:0000:0000::/64");
    expect(from("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(from("64:ff9b::192.0.2.1")).toBe("0064:ff9b:0000:0000::/64");
  });
});
