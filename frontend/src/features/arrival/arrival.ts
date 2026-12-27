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
