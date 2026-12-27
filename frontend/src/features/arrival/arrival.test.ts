import { describe, expect, it } from "vitest";
import {
  calculateArrival,
  calculateArrivalPlan,
  formatDistance,
  formatDuration,
  osmDirectionsUrl,
  preBookingWarning,
} from "./arrival";

describe("calculateArrival (matches backend spec §21 + Phase 8)", () => {
  const now = new Date("2026-12-27T10:00:00Z");

  it("handles spec Example 1 (queue=20, travel=15, buffer=5 -> LEAVE_NOW)", () => {
    const r = calculateArrival(now, 20, 15, 5);
    expect(r.status).toBe("LEAVE_NOW");
    expect(r.label).toBe("Leave now");
    expect(r.bufferMinutes).toBe(0);
    expect(r.expectedServiceAt?.toISOString()).toBe("2026-12-27T10:20:00.000Z");
    expect(r.reportBy?.toISOString()).toBe("2026-12-27T10:15:00.000Z");
    expect(r.leaveBy?.toISOString()).toBe("2026-12-27T10:00:00.000Z");
  });

  it("handles spec Example 2 (queue=30, travel=15, buffer=5 -> ON_TRACK / Safe to wait)", () => {
    const r = calculateArrival(now, 30, 15, 5);
    expect(r.status).toBe("ON_TRACK");
    expect(r.label).toBe("Safe to wait");
    expect(r.bufferMinutes).toBe(10);
  });

  it("handles spec Example 3 (queue=15, travel=25, buffer=5 -> LIKELY_LATE)", () => {
    const r = calculateArrival(now, 15, 25, 5);
    expect(r.status).toBe("LIKELY_LATE");
    expect(r.label).toBe("Unlikely to reach before the turn");
  });

  it("handles AT_RISK and boundary conditions", () => {
    expect(calculateArrival(now, 25, 15, 5).status).toBe("ON_TRACK");
    expect(calculateArrival(now, 24.99, 15, 5).status).toBe("LEAVE_NOW");
    expect(calculateArrival(now, 19.99, 15, 5).status).toBe("AT_RISK");
    expect(calculateArrival(now, 19.99, 15, 5).label).toBe("Likely late");
    expect(calculateArrival(now, 15, 15, 5).status).toBe("LIKELY_LATE");
    expect(calculateArrival(now, null, 15, 5).status).toBe("ESTIMATE_UNAVAILABLE");
    expect(calculateArrival(now, 20, null, 5).status).toBe("ESTIMATE_UNAVAILABLE");
  });

  it("formats distances and human-readable durations cleanly", () => {
    expect(formatDistance(450)).toBe("450 m");
    expect(formatDistance(3700)).toBe("3.7 km");
    expect(formatDuration(14)).toBe("14 min");
    expect(formatDuration(90)).toBe("1 hr 30 min");
    expect(formatDuration(1500)).toBe("1d 1 hr");
  });

  it("computes soft pre-booking long-distance warnings", () => {
    expect(preBookingWarning(15, 40, 5)?.severity).toBe("high");
    expect(preBookingWarning(20, 18, 5)?.severity).toBe("medium");
    expect(preBookingWarning(35, 10, 5)).toBeNull();
  });

  it("computes Phase 8.2 arrival plan with travel safety buffer and all 6 states", () => {
    expect(calculateArrivalPlan(now, 40, 15, 5, 5).status).toBe("SAFE_TO_WAIT");
    expect(calculateArrivalPlan(now, 30, 15, 5, 5).status).toBe("PREPARE_TO_LEAVE");
    expect(calculateArrivalPlan(now, 26, 15, 5, 5).status).toBe("LEAVE_NOW");
    const late = calculateArrivalPlan(now, 20, 15, 5, 5);
    expect(late.status).toBe("POTENTIALLY_LATE");
    expect(late.potentialLatenessMinutes).toBe(5);
    expect(calculateArrivalPlan(now, 20, null, 5, 5).status).toBe("ROUTING_UNAVAILABLE");
    expect(calculateArrivalPlan(now, null, 15, 5, 5).status).toBe("QUEUE_UNAVAILABLE");
    expect(calculateArrivalPlan(now, 40, 15, 5, 5, 1).status).toBe("YOUR_TURN_APPROACHING");
  });

  it("builds profile-specific OpenStreetMap directions URLs", () => {
    expect(osmDirectionsUrl({ lat: 27.17, lng: 78.0 }, { lat: 27.18, lng: 78.01 }, "walking")).toContain("fossgis_osrm_foot");
    expect(osmDirectionsUrl({ lat: 27.17, lng: 78.0 }, { lat: 27.18, lng: 78.01 }, "cycling")).toContain("fossgis_osrm_bike");
    expect(osmDirectionsUrl({ lat: 27.17, lng: 78.0 }, { lat: 27.18, lng: 78.01 }, "driving")).toContain("fossgis_osrm_car");
  });
});
