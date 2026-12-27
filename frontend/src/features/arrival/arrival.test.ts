import { describe, expect, it } from "vitest";
import { calculateArrival, formatDistance } from "./arrival";

describe("calculateArrival (matches backend spec §21)", () => {
  const now = new Date("2026-12-27T10:00:00Z");

  it("handles spec Example 1 (queue=20, travel=15, buffer=5 -> LEAVE_NOW)", () => {
    const r = calculateArrival(now, 20, 15, 5);
    expect(r.status).toBe("LEAVE_NOW");
    expect(r.bufferMinutes).toBe(0);
    expect(r.expectedServiceAt?.toISOString()).toBe("2026-12-27T10:20:00.000Z");
    expect(r.reportBy?.toISOString()).toBe("2026-12-27T10:15:00.000Z");
    expect(r.leaveBy?.toISOString()).toBe("2026-12-27T10:00:00.000Z");
  });

  it("handles spec Example 2 (queue=30, travel=15, buffer=5 -> ON_TRACK)", () => {
    const r = calculateArrival(now, 30, 15, 5);
    expect(r.status).toBe("ON_TRACK");
    expect(r.bufferMinutes).toBe(10);
  });

  it("handles spec Example 3 (queue=15, travel=25, buffer=5 -> LIKELY_LATE)", () => {
    const r = calculateArrival(now, 15, 25, 5);
    expect(r.status).toBe("LIKELY_LATE");
  });

  it("handles AT_RISK and boundary conditions", () => {
    expect(calculateArrival(now, 25, 15, 5).status).toBe("ON_TRACK");
    expect(calculateArrival(now, 24.99, 15, 5).status).toBe("LEAVE_NOW");
    expect(calculateArrival(now, 19.99, 15, 5).status).toBe("AT_RISK");
    expect(calculateArrival(now, 15, 15, 5).status).toBe("LIKELY_LATE");
    expect(calculateArrival(now, null, 15, 5).status).toBe("ESTIMATE_UNAVAILABLE");
    expect(calculateArrival(now, 20, null, 5).status).toBe("ESTIMATE_UNAVAILABLE");
  });

  it("formats distances cleanly", () => {
    expect(formatDistance(450)).toBe("450 m");
    expect(formatDistance(3700)).toBe("3.7 km");
  });
});
