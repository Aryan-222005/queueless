import { AlertTriangle, CheckCircle2, Clock, Info, PauseCircle, XCircle } from "lucide-react";
import type { ArrivalPlanStatus, ArrivalStatus } from "../features/arrival/arrival";

const TOKEN_STYLES: Record<string, { label: string; cls: string; Icon: typeof Clock }> = {
  WAITING: { label: "Waiting", cls: "bg-slate-100 text-slate-800 border-slate-200", Icon: Clock },
  CALLED: { label: "Called — report now", cls: "bg-amber-50 text-amber-900 border-amber-300", Icon: AlertTriangle },
  CHECKED_IN: { label: "Checked in", cls: "bg-teal-50 text-teal-800 border-teal-200", Icon: CheckCircle2 },
  SERVING: { label: "In service", cls: "bg-emerald-50 text-emerald-800 border-emerald-200", Icon: CheckCircle2 },
  COMPLETED: { label: "Completed", cls: "bg-emerald-50 text-emerald-800 border-emerald-200", Icon: CheckCircle2 },
  CANCELLED: { label: "Cancelled", cls: "bg-slate-100 text-slate-600 border-slate-200", Icon: XCircle },
  NO_SHOW: { label: "No-show", cls: "bg-red-50 text-red-800 border-red-200", Icon: XCircle },
  EXPIRED: { label: "Expired", cls: "bg-slate-100 text-slate-600 border-slate-200", Icon: PauseCircle },
};

export function TokenStatusBadge({ status }: { status: string }) {
  const cfg = TOKEN_STYLES[status] || TOKEN_STYLES.WAITING;
  const Icon = cfg.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {cfg.label}
    </span>
  );
}

const ARRIVAL_STYLES: Record<ArrivalStatus, { label: string; cls: string; Icon: typeof CheckCircle2 }> = {
  ON_TRACK: { label: "Safe to wait", cls: "bg-emerald-50 text-emerald-900 border-emerald-200", Icon: CheckCircle2 },
  LEAVE_NOW: { label: "Leave now", cls: "bg-amber-50 text-amber-900 border-amber-300", Icon: Clock },
  AT_RISK: { label: "Likely late", cls: "bg-orange-50 text-orange-900 border-orange-300", Icon: AlertTriangle },
  LIKELY_LATE: { label: "Unlikely to reach before the turn", cls: "bg-red-50 text-red-900 border-red-300", Icon: AlertTriangle },
  ESTIMATE_UNAVAILABLE: { label: "Travel estimate unavailable", cls: "bg-slate-100 text-slate-700 border-slate-200", Icon: Info },
};

export function ArrivalStatusBanner({ status, message }: { status: ArrivalStatus; message: string }) {
  const cfg = ARRIVAL_STYLES[status];
  const Icon = cfg.Icon;
  return (
    <div role="status" className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${cfg.cls}`}>
      <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{cfg.label}</p>
        <p className="text-sm opacity-90">{message}</p>
      </div>
    </div>
  );
}

const PLAN_STYLES: Record<ArrivalPlanStatus, { label: string; cls: string; Icon: typeof CheckCircle2 }> = {
  SAFE_TO_WAIT: { label: "Safe to wait", cls: "bg-emerald-50 text-emerald-900 border-emerald-200", Icon: CheckCircle2 },
  PREPARE_TO_LEAVE: { label: "Prepare to leave", cls: "bg-sky-50 text-sky-900 border-sky-200", Icon: Clock },
  LEAVE_NOW: { label: "Leave now", cls: "bg-amber-50 text-amber-900 border-amber-300", Icon: Clock },
  YOUR_TURN_APPROACHING: { label: "Your turn is approaching", cls: "bg-teal-50 text-teal-900 border-teal-300", Icon: Clock },
  POTENTIALLY_LATE: { label: "Potentially late", cls: "bg-red-50 text-red-900 border-red-300", Icon: AlertTriangle },
  ROUTING_UNAVAILABLE: { label: "Routing unavailable", cls: "bg-slate-100 text-slate-700 border-slate-200", Icon: Info },
  QUEUE_UNAVAILABLE: { label: "Queue estimate unavailable", cls: "bg-slate-100 text-slate-700 border-slate-200", Icon: PauseCircle },
};

export function ArrivalPlanBanner({ status, message }: { status: ArrivalPlanStatus; message: string }) {
  const cfg = PLAN_STYLES[status];
  const Icon = cfg.Icon;
  return (
    <div role="status" className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${cfg.cls}`}>
      <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{cfg.label}</p>
        <p className="text-sm opacity-90">{message}</p>
      </div>
    </div>
  );
}
