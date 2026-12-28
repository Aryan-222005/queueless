/**
 * Smart Arrival Assistant calculation (exact mirror of backend/app/services/arrival.py).
 *
 *   T_service   = T_now + T_queue
 *   T_report    = T_service - T_buffer
 *   T_departure = T_report - T_travel
 *   S           = T_queue - T_travel - T_buffer
 *   T_arrival   = T_now + T_travel
 */

export type ArrivalStatus =
  | "ON_TRACK"
  | "LEAVE_NOW"
  | "AT_RISK"
  | "LIKELY_LATE"
  | "ESTIMATE_UNAVAILABLE";

export interface ArrivalResult {
  status: ArrivalStatus;
  label: string;
  expectedServiceAt: Date | null;
  reportBy: Date | null;
  leaveBy: Date | null;
  arrivalIfLeaveNow: Date | null;
  bufferMinutes: number | null;
  message: string;
}

export interface PreBookingWarning {
  severity: "high" | "medium";
  title: string;
  message: string;
}

export const STATUS_LABELS: Record<ArrivalStatus, string> = {
  ON_TRACK: "Safe to wait",
  LEAVE_NOW: "Leave now",
  AT_RISK: "Likely late",
  LIKELY_LATE: "Unlikely to reach before the turn",
  ESTIMATE_UNAVAILABLE: "Travel estimate unavailable",
};

const ON_TRACK_THRESHOLD_MIN = 5;

export function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || Number.isNaN(minutes) || minutes < 0) return "—";
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  const days = Math.floor(total / 1440);
  const rem = total % 1440;
  const hours = Math.floor(rem / 60);
  const mins = rem % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours} hr` : `${days}d`;
  return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`;
}

export function calculateArrival(
  now: Date,
  queueMinutes: number | null,
  travelMinutes: number | null,
  bufferMinutes = 5
): ArrivalResult {
  if (queueMinutes === null || travelMinutes === null || queueMinutes < 0 || travelMinutes < 0) {
    return {
      status: "ESTIMATE_UNAVAILABLE",
      label: STATUS_LABELS.ESTIMATE_UNAVAILABLE,
      expectedServiceAt: null,
      reportBy: null,
      leaveBy: null,
      arrivalIfLeaveNow: null,
      bufferMinutes: null,
      message: "Travel estimate unavailable. You can still track your token.",
    };
  }
  const ms = (min: number) => min * 60_000;
  const expectedServiceAt = new Date(now.getTime() + ms(queueMinutes));
  const reportBy = new Date(expectedServiceAt.getTime() - ms(bufferMinutes));
  const leaveBy = new Date(reportBy.getTime() - ms(travelMinutes));
  const arrivalIfLeaveNow = new Date(now.getTime() + ms(travelMinutes));
  const slack = queueMinutes - travelMinutes - bufferMinutes;

  let status: ArrivalStatus;
  let message: string;
  if (arrivalIfLeaveNow.getTime() >= expectedServiceAt.getTime()) {
    status = "LIKELY_LATE";
    message = "You are unlikely to reach before your expected turn. Consider contacting the desk or booking closer to departure.";
  } else if (slack < 0) {
    status = "AT_RISK";
    message = "You may arrive after your recommended reporting deadline.";
  } else if (slack < ON_TRACK_THRESHOLD_MIN) {
    status = "LEAVE_NOW";
    message = "Leave now to preserve your recommended check-in buffer.";
  } else {
    status = "ON_TRACK";
    message = `Safe to wait. Leave within ${formatDuration(Math.floor(slack))}.`;
  }

  return {
    status,
    label: STATUS_LABELS[status],
    expectedServiceAt,
    reportBy,
    leaveBy,
    arrivalIfLeaveNow,
    bufferMinutes: slack,
    message,
  };
}

export function preBookingWarning(
  queueMinutes: number | null,
  travelMinutes: number | null,
  bufferMinutes = 5
): PreBookingWarning | null {
  if (queueMinutes == null || travelMinutes == null) return null;
  if (travelMinutes >= queueMinutes) {
    return {
      severity: "high",
      title: "Travel time exceeds estimated queue wait",
      message: `Estimated travel (${formatDuration(travelMinutes)}) is longer than the current queue wait (${formatDuration(queueMinutes)}). You may miss your turn if you book now, though you can still proceed.`,
    };
  }
  if (travelMinutes + bufferMinutes > queueMinutes) {
    return {
      severity: "medium",
      title: "Tight arrival window",
      message: `With ${formatDuration(travelMinutes)} of travel and a ${bufferMinutes} min check-in buffer, you will need to leave immediately after booking.`,
    };
  }
  return null;
}

export function formatClock(d: Date | null, timeZone?: string): string {
  if (!d) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(d);
  } catch {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
}

export function formatDistance(meters?: number | null): string {
  if (meters == null) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export type ArrivalPlanStatus =
  | "SAFE_TO_WAIT"
  | "PREPARE_TO_LEAVE"
  | "LEAVE_NOW"
  | "YOUR_TURN_APPROACHING"
  | "POTENTIALLY_LATE"
  | "ROUTING_UNAVAILABLE"
  | "QUEUE_UNAVAILABLE";

export interface ArrivalPlan {
  status: ArrivalPlanStatus;
  label: string;
  queueWaitMinutes: number | null;
  baseTravelMinutes: number | null;
  safetyBufferMinutes: number;
  adjustedTravelMinutes: number | null;
  checkInBufferMinutes: number;
  expectedServiceAt: Date | null;
  reportBy: Date | null;
  leaveBy: Date | null;
  timeUntilDepartureMinutes: number | null;
  potentialLatenessMinutes: number | null;
  message: string;
}

export const PLAN_STATUS_LABELS: Record<ArrivalPlanStatus, string> = {
  SAFE_TO_WAIT: "Safe to wait",
  PREPARE_TO_LEAVE: "Prepare to leave",
  LEAVE_NOW: "Leave now",
  YOUR_TURN_APPROACHING: "Your turn is approaching",
  POTENTIALLY_LATE: "Potentially late",
  ROUTING_UNAVAILABLE: "Routing unavailable",
  QUEUE_UNAVAILABLE: "Queue estimate unavailable",
};

/**
 * Smart Arrival Assistant calculation:
 *   Adjusted travel = baseTravel + travelSafetyBuffer
 *   Reporting deadline = expectedServiceAt - checkInBuffer
 *   Recommended departure = reportingDeadline - adjustedTravel
 * Note: Travel safety buffer accounts for non-traffic-aware OSRM estimates; never claims live traffic.
 */
export function calculateArrivalPlan(
  now: Date,
  queueMinutes: number | null,
  baseTravelMinutes: number | null,
  checkInBufferMinutes = 5,
  safetyBufferMinutes = 5,
  peopleAhead?: number | null
): ArrivalPlan {
  const safety = Math.max(safetyBufferMinutes, 0);
  const checkin = Math.max(checkInBufferMinutes, 0);
  const ms = (min: number) => min * 60_000;

  if (queueMinutes === null || queueMinutes < 0) {
    const adj = baseTravelMinutes !== null && baseTravelMinutes >= 0 ? baseTravelMinutes + safety : null;
    return {
      status: "QUEUE_UNAVAILABLE",
      label: PLAN_STATUS_LABELS.QUEUE_UNAVAILABLE,
      queueWaitMinutes: null,
      baseTravelMinutes,
      safetyBufferMinutes: safety,
      adjustedTravelMinutes: adj,
      checkInBufferMinutes: checkin,
      expectedServiceAt: null,
      reportBy: null,
      leaveBy: null,
      timeUntilDepartureMinutes: null,
      potentialLatenessMinutes: null,
      message: "Queue waiting-time estimate is currently unavailable. Your place in line is still tracked.",
    };
  }

  const expectedServiceAt = new Date(now.getTime() + ms(queueMinutes));
  const reportBy = new Date(expectedServiceAt.getTime() - ms(checkin));

  if (baseTravelMinutes === null || baseTravelMinutes < 0) {
    if (peopleAhead != null && peopleAhead <= 2) {
      return {
        status: "YOUR_TURN_APPROACHING",
        label: PLAN_STATUS_LABELS.YOUR_TURN_APPROACHING,
        queueWaitMinutes: queueMinutes,
        baseTravelMinutes: null,
        safetyBufferMinutes: safety,
        adjustedTravelMinutes: null,
        checkInBufferMinutes: checkin,
        expectedServiceAt,
        reportBy,
        leaveBy: null,
        timeUntilDepartureMinutes: null,
        potentialLatenessMinutes: null,
        message: `Only ${peopleAhead} ahead of you. Head to the waiting area and be ready for check-in.`,
      };
    }
    return {
      status: "ROUTING_UNAVAILABLE",
      label: PLAN_STATUS_LABELS.ROUTING_UNAVAILABLE,
      queueWaitMinutes: queueMinutes,
      baseTravelMinutes: null,
      safetyBufferMinutes: safety,
      adjustedTravelMinutes: null,
      checkInBufferMinutes: checkin,
      expectedServiceAt,
      reportBy,
      leaveBy: null,
      timeUntilDepartureMinutes: null,
      potentialLatenessMinutes: null,
      message: "Travel route estimate is unavailable. Enter a manual travel duration or pick a starting point.",
    };
  }

  const adjustedTravelMinutes = baseTravelMinutes + safety;
  const leaveBy = new Date(reportBy.getTime() - ms(adjustedTravelMinutes));
  const remaining = (leaveBy.getTime() - now.getTime()) / 60_000;

  let status: ArrivalPlanStatus;
  let potentialLatenessMinutes: number | null = null;
  let message: string;

  if (remaining < 0) {
    status = "POTENTIALLY_LATE";
    potentialLatenessMinutes = Math.abs(remaining);
    message = `You may arrive about ${formatDuration(potentialLatenessMinutes)} after your recommended reporting deadline (buffered estimate; does not include live traffic).`;
  } else if (peopleAhead != null && peopleAhead <= 2) {
    status = "YOUR_TURN_APPROACHING";
    message = `Only ${peopleAhead} ahead of you. Stay nearby and be ready for check-in.`;
  } else if (remaining < 2) {
    status = "LEAVE_NOW";
    message = "Leave now to preserve your check-in and travel safety buffers.";
  } else if (remaining < 10) {
    status = "PREPARE_TO_LEAVE";
    message = `Prepare to leave in ${formatDuration(remaining)}.`;
  } else {
    status = "SAFE_TO_WAIT";
    message = `Safe to wait. Recommended departure in ${formatDuration(remaining)}.`;
  }

  return {
    status,
    label: PLAN_STATUS_LABELS[status],
    queueWaitMinutes: queueMinutes,
    baseTravelMinutes,
    safetyBufferMinutes: safety,
    adjustedTravelMinutes,
    checkInBufferMinutes: checkin,
    expectedServiceAt,
    reportBy,
    leaveBy,
    timeUntilDepartureMinutes: remaining,
    potentialLatenessMinutes,
    message,
  };
}

export function osmDirectionsUrl(
  origin: { lat: number; lng: number } | null,
  dest: { lat: number; lng: number },
  profile: "driving" | "walking" | "cycling"
): string {
  const engine =
    profile === "walking"
      ? "fossgis_osrm_foot"
      : profile === "cycling"
      ? "fossgis_osrm_bike"
      : "fossgis_osrm_car";
  const route = origin ? `${origin.lat},${origin.lng};${dest.lat},${dest.lng}` : `;${dest.lat},${dest.lng}`;
  return `https://www.openstreetmap.org/directions?engine=${engine}&route=${encodeURIComponent(route)}`;
}
