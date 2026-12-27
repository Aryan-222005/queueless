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
  expectedServiceAt: Date | null;
  reportBy: Date | null;
  leaveBy: Date | null;
  arrivalIfLeaveNow: Date | null;
  bufferMinutes: number | null;
  message: string;
}

const ON_TRACK_THRESHOLD_MIN = 5;

export function calculateArrival(
  now: Date,
  queueMinutes: number | null,
  travelMinutes: number | null,
  bufferMinutes = 5
): ArrivalResult {
  if (queueMinutes === null || travelMinutes === null || queueMinutes < 0 || travelMinutes < 0) {
    return {
      status: "ESTIMATE_UNAVAILABLE",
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
    message = "You are likely to miss your turn. Consider contacting the service desk or rescheduling.";
  } else if (slack < 0) {
    status = "AT_RISK";
    message = "You may arrive after your recommended reporting time.";
  } else if (slack < ON_TRACK_THRESHOLD_MIN) {
    status = "LEAVE_NOW";
    message = "Leave now to preserve your recommended check-in buffer.";
  } else {
    status = "ON_TRACK";
    message = `You are on schedule. Leave within ${Math.floor(slack)} minutes.`;
  }

  return {
    status,
    expectedServiceAt,
    reportBy,
    leaveBy,
    arrivalIfLeaveNow,
    bufferMinutes: slack,
    message,
  };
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
