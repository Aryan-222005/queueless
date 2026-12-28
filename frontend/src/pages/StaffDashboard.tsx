import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  UserCheck,
  UserX,
  Wifi,
} from "lucide-react";
import { api, ApiError } from "../services/api";
import { useQueueSocket } from "../services/ws";
import { TokenStatusBadge } from "../components/StatusBadge";

function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${String(rem).padStart(2, "0")}s` : `${m}m`;
}

function formatMMSS(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function StaffDashboard() {
  const qc = useQueryClient();
  const [selectedCounterId, setSelectedCounterId] = useState<string>("");
  const [selectedQueueId, setSelectedQueueId] = useState<string>("");
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [checkinCodeInput, setCheckinCodeInput] = useState<string>("");
  const [walkInLabel, setWalkInLabel] = useState<string>("");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const clockOffsetRef = useRef<number>(0);

  // Tick every second for smooth grace-period countdown & service timers
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const { data: wsData, isLoading, error } = useQuery({
    queryKey: ["staff-workspace"],
    queryFn: () => api<{ counters: any[]; server_time?: string }>("/staff/workspace"),
    refetchInterval: 20_000,
  });

  // Track server clock skew so countdowns match server-authoritative grace deadline
  useEffect(() => {
    if (wsData?.server_time) {
      const serverMs = Date.parse(wsData.server_time);
      if (!Number.isNaN(serverMs)) {
        clockOffsetRef.current = serverMs - Date.now();
      }
    }
  }, [wsData?.server_time]);

  const counters = useMemo(() => wsData?.counters || [], [wsData?.counters]);
  const counter = counters.find((c) => c.id === selectedCounterId) || counters[0];
  const activeQueue = counter?.queues.find((q: any) => q.id === selectedQueueId) || counter?.queues[0];

  const isHealthcare =
    counter?.organization.type === "HEALTHCARE" || counter?.organization.type === "HOSPITAL";
  const personTerm = isHealthcare ? "Patient" : counter?.organization.type === "UNIVERSITY" || counter?.organization.type === "EDUCATION" ? "Student" : "Customer";

  const queueIds = useMemo(
    () => counters.flatMap((c: any) => c.queues.map((q: any) => q.id)),
    [counters]
  );

  const onWsEvent = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["staff-workspace"] });
    qc.invalidateQueries({ queryKey: ["staff-waiting"] });
    qc.invalidateQueries({ queryKey: ["staff-late"] });
    qc.invalidateQueries({ queryKey: ["staff-activity"] });
  }, [qc]);

  const wsStatus = useQueueSocket(queueIds, onWsEvent, onWsEvent);

  const { data: waitingData } = useQuery({
    queryKey: ["staff-waiting", activeQueue?.id],
    queryFn: () => api<{ items: any[] }>(`/staff/queues/${activeQueue.id}/waiting`),
    enabled: Boolean(activeQueue?.id),
    refetchInterval: 15_000,
  });

  const { data: lateData } = useQuery({
    queryKey: ["staff-late"],
    queryFn: () => api<{ items: any[] }>("/staff/late-requests"),
    enabled: counters.length > 0,
  });

  const { data: activity } = useQuery({
    queryKey: ["staff-activity"],
    queryFn: () => api<any>("/staff/activity"),
    enabled: counters.length > 0,
  });

  const runAction = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: any }) => api(path, { method: "POST", body }),
    onSuccess: () => {
      setBannerError(null);
      onWsEvent();
    },
    onError: (err) => setBannerError(err instanceof ApiError ? err.message : "Action failed."),
  });

  if (isLoading) {
    return <div className="mx-auto max-w-6xl px-4 py-8"><div className="h-64 animate-pulse rounded-xl bg-white border border-slate-200" /></div>;
  }

  if (error || !counter) {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center space-y-2">
        <h1 className="text-xl font-bold text-navy-900">Staff Desk</h1>
        <p className="text-sm text-slate-600">No counters are assigned to your account yet.</p>
      </div>
    );
  }

  const cur = counter.current;
  const authNowMs = nowMs + clockOffsetRef.current;
  const totalWaitingForCounter = (counter.queues || []).reduce(
    (sum: number, q: any) => sum + (q.summary?.waiting || 0),
    0
  );

  // Server-authoritative grace period countdown
  const graceDeadlineMs = cur?.grace_deadline ? Date.parse(cur.grace_deadline) : null;
  const graceRemainingMs = graceDeadlineMs != null && !Number.isNaN(graceDeadlineMs) ? graceDeadlineMs - authNowMs : null;
  const graceExpired = graceRemainingMs != null && graceRemainingMs <= 0;

  // Live service duration timer
  const startedMs = cur?.service_started_at ? Date.parse(cur.service_started_at) : null;
  const serviceElapsedSec = startedMs != null && !Number.isNaN(startedMs) ? (authNowMs - startedMs) / 1000 : null;
  const expectedSvcSec = (cur?.expected_service_minutes || 0) * 60;
  const isOvertime = serviceElapsedSec != null && expectedSvcSec > 0 && serviceElapsedSec > expectedSvcSec;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 space-y-6">
      {/* Header & Counter Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900">{counter.organization.name}</h1>
          <p className="flex items-center gap-2 text-xs text-slate-500">
            <span>{counter.department}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <Wifi className={`h-3 w-3 ${wsStatus === "connected" ? "text-emerald-600" : "text-amber-500"}`} />
              {wsStatus === "connected" ? "Live" : "Syncing"}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {counters.length > 1 && (
            <select
              aria-label="Select counter"
              value={counter.id}
              onChange={(e) => {
                setSelectedCounterId(e.target.value);
                setSelectedQueueId("");
                setBannerError(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-navy-900"
            >
              {counters.map((c: any) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.department}){new Set(counters.map((x: any) => x.organization.id)).size > 1 ? ` — ${c.organization.name}` : ""}
                </option>
              ))}
            </select>
          )}
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            {(["OPEN", "PAUSED", "CLOSED"] as const).map((st) => (
              <button
                key={st}
                type="button"
                disabled={runAction.isPending}
                onClick={() => runAction.mutate({ path: `/staff/counters/${counter.id}/status`, body: { status: st } })}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  counter.status === st ? "bg-navy-900 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
      </div>

      {bannerError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {bannerError}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Current Customer & Primary Action */}
        <div className="lg:col-span-7 space-y-5">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-600 uppercase tracking-wider">
                {counter.name} — Current {personTerm}
              </h2>
              <span className={`text-xs font-semibold ${counter.status === "OPEN" ? "text-emerald-700" : "text-amber-700"}`}>
                Counter {counter.status}
              </span>
            </div>

            {cur ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-4xl font-bold tracking-tight text-navy-900">{cur.token_number}</p>
                      {cur.is_walk_in && (
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                          Walk-in
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-base font-medium text-slate-800">{cur.customer}</p>
                    <p className="text-xs text-slate-500">
                      {cur.queue_name}
                      {cur.priority_category ? ` · Priority: ${cur.priority_category}` : ""}
                    </p>
                  </div>
                  <TokenStatusBadge status={cur.status} />
                </div>

                {/* Live grace-period countdown (CALLED) */}
                {cur.status === "CALLED" && graceRemainingMs != null && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                      graceExpired
                        ? "border-red-200 bg-red-50 text-red-900"
                        : graceRemainingMs < 60_000
                        ? "border-amber-300 bg-amber-50 text-amber-950"
                        : "border-slate-200 bg-slate-50 text-slate-700"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <p className="font-semibold">
                        {graceExpired ? "Grace period expired — No-show now enabled" : `Grace period remaining: ${formatMMSS(graceRemainingMs)}`}
                      </p>
                      <p className="opacity-80">
                        Called {cur.called_at ? new Date(cur.called_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—"}
                        {" · "}Report by {new Date(cur.grace_deadline).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </p>
                    </div>
                  </div>
                )}

                {/* Live service timer (SERVING) */}
                {cur.status === "SERVING" && serviceElapsedSec != null && (
                  <div
                    className={`flex items-center justify-between rounded-lg border px-3.5 py-2 text-xs ${
                      isOvertime ? "border-amber-300 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"
                    }`}
                  >
                    <span className="font-semibold">Service duration: {formatElapsed(serviceElapsedSec)}</span>
                    <span>Expected: {cur.expected_service_minutes || "—"}m {isOvertime ? "· Over expected" : ""}</span>
                  </div>
                )}

                {/* State-driven primary & secondary controls */}
                <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100">
                  {cur.status === "CALLED" && cur.requires_check_in && (
                    <>
                      <button
                        type="button"
                        disabled={runAction.isPending}
                        onClick={() => runAction.mutate({ path: `/staff/tokens/${cur.id}/check-in` })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-600 disabled:opacity-50"
                      >
                        <UserCheck className="h-4 w-4" /> Confirm Check-in
                      </button>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!checkinCodeInput.trim()) return;
                          runAction.mutate({
                            path: `/staff/tokens/${cur.id}/verify-checkin-code`,
                            body: { code: checkinCodeInput.trim() },
                          });
                          setCheckinCodeInput("");
                        }}
                        className="inline-flex items-center gap-1.5"
                      >
                        <input
                          value={checkinCodeInput}
                          onChange={(e) => setCheckinCodeInput(e.target.value)}
                          placeholder="Or paste QR check-in code"
                          aria-label="Verify customer check-in code"
                          className="w-44 rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-mono"
                        />
                        <button
                          type="submit"
                          disabled={runAction.isPending || !checkinCodeInput.trim()}
                          className="rounded-lg border border-teal-700 px-3 py-2 text-xs font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-40"
                        >
                          Verify Code
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const BD = (window as any).BarcodeDetector;
                            if (!BD || !navigator.mediaDevices?.getUserMedia) {
                              setBannerError("Camera QR scanning is not supported in this browser. Please enter the check-in code manually.");
                              return;
                            }
                            try {
                              const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
                              const video = document.createElement("video");
                              video.srcObject = stream;
                              await video.play();
                              const detector = new BD({ formats: ["qr_code"] });
                              const deadline = Date.now() + 10_000;
                              let found: string | null = null;
                              while (Date.now() < deadline && !found) {
                                const codes = await detector.detect(video);
                                if (codes?.length && codes[0].rawValue) found = codes[0].rawValue;
                                else await new Promise((r) => setTimeout(r, 250));
                              }
                              stream.getTracks().forEach((t) => t.stop());
                              if (found) {
                                runAction.mutate({
                                  path: `/staff/tokens/${cur.id}/verify-checkin-code`,
                                  body: { code: found.trim() },
                                });
                              } else {
                                setBannerError("No QR code detected within 10 seconds. Please enter the code manually.");
                              }
                            } catch {
                              setBannerError("Camera permission denied or unavailable. Please enter the check-in code manually.");
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Camera className="h-3.5 w-3.5" /> Scan QR
                        </button>
                      </form>
                    </>
                  )}
                  {(cur.status === "CHECKED_IN" || (cur.status === "CALLED" && !cur.requires_check_in)) && (
                    <button
                      type="button"
                      disabled={runAction.isPending}
                      onClick={() => runAction.mutate({ path: `/staff/tokens/${cur.id}/start` })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
                    >
                      <Play className="h-4 w-4" /> Start Service
                    </button>
                  )}
                  {cur.status === "SERVING" && (
                    <button
                      type="button"
                      disabled={runAction.isPending}
                      onClick={() => runAction.mutate({ path: `/staff/tokens/${cur.id}/complete` })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" /> Complete Service
                    </button>
                  )}
                  {["CALLED", "CHECKED_IN"].includes(cur.status) && (
                    <button
                      type="button"
                      disabled={runAction.isPending}
                      onClick={() => runAction.mutate({ path: `/staff/tokens/${cur.id}/requeue` })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Requeue
                    </button>
                  )}
                  {cur.status === "CALLED" && (
                    <button
                      type="button"
                      disabled={runAction.isPending || !graceExpired}
                      title={!graceExpired && graceRemainingMs != null ? `Wait ${formatMMSS(graceRemainingMs)} for grace period to expire` : "Mark as no-show"}
                      onClick={() => {
                        if (window.confirm(`Mark ${cur.token_number} as no-show?`)) {
                          runAction.mutate({ path: `/staff/tokens/${cur.id}/no-show` });
                        }
                      }}
                      className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      {graceExpired || graceRemainingMs == null ? "Mark No-show" : `No-show (${formatMMSS(graceRemainingMs)})`}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="py-6 text-center space-y-4">
                <p className="text-sm text-slate-500">
                  {totalWaitingForCounter === 0
                    ? `No waiting ${personTerm.toLowerCase()}s in assigned queues.`
                    : `No ${personTerm.toLowerCase()} currently called at ${counter.name}.`}
                </p>
                <button
                  type="button"
                  disabled={counter.status !== "OPEN" || totalWaitingForCounter === 0 || runAction.isPending}
                  onClick={() => runAction.mutate({ path: `/staff/counters/${counter.id}/call-next` })}
                  className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-6 py-3 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
                >
                  {runAction.isPending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  Call Next {personTerm}
                </button>
              </div>
            )}
          </section>

          {/* Waiting Queue List + Walk-in Issuance */}
          <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
              <div className="flex items-center gap-2 overflow-x-auto">
                {counter.queues.map((q: any) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setSelectedQueueId(q.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      activeQueue?.id === q.id ? "bg-slate-100 text-navy-900" : "text-slate-500 hover:text-navy-900"
                    }`}
                  >
                    {q.name} ({q.summary.waiting})
                  </button>
                ))}
              </div>
              <span className="text-xs text-slate-500">
                Est. wait: {activeQueue?.summary.estimated_wait_minutes != null ? `${activeQueue.summary.estimated_wait_minutes} min` : "—"}
              </span>
            </div>

            {activeQueue && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runAction.mutate({
                    path: `/staff/queues/${activeQueue.id}/walk-in`,
                    body: { label: walkInLabel.trim() || "Walk-in" },
                  });
                  setWalkInLabel("");
                }}
                className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5"
              >
                <input
                  value={walkInLabel}
                  onChange={(e) => setWalkInLabel(e.target.value)}
                  placeholder={`Add walk-in ${personTerm.toLowerCase()} (optional label)`}
                  className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={runAction.isPending || activeQueue.status !== "OPEN"}
                  className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-600 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" /> Issue Walk-in Token
                </button>
              </form>
            )}

            {!waitingData?.items.length ? (
              <p className="p-6 text-center text-sm text-slate-500">No {personTerm.toLowerCase()}s waiting in this queue.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {waitingData.items.map((t: any, idx: number) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      <span className="w-6 text-xs font-medium text-slate-400">#{idx + 1}</span>
                      <span className="text-sm font-bold text-navy-900">{t.token_number}</span>
                      <span className="text-sm text-slate-700">{t.customer}</span>
                      {t.is_walk_in && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          Walk-in
                        </span>
                      )}
                      {t.priority_category && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                          {t.priority_category}
                        </span>
                      )}
                    </div>
                    {activeQueue?.priority_enabled && (
                      <select
                        aria-label={`Priority for ${t.token_number}`}
                        value={t.priority_category || ""}
                        onChange={(e) =>
                          runAction.mutate({
                            path: `/staff/tokens/${t.id}/priority`,
                            body: { category: e.target.value || null },
                          })
                        }
                        className="rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
                      >
                        <option value="">Regular</option>
                        {activeQueue.priority_categories.map((cat: string) => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Right: Late Requests & Personal Stats */}
        <div className="lg:col-span-5 space-y-5">
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
              <Clock className="h-4 w-4 text-teal-700" /> Running-late requests ({lateData?.items.length || 0})
            </h2>
            {!lateData?.items.length ? (
              <p className="text-xs text-slate-500">No pending grace-period extension requests.</p>
            ) : (
              <ul className="space-y-3">
                {lateData.items.map((r: any) => (
                  <li key={r.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-navy-900">
                        {r.token.token_number} · {r.token.customer}
                      </span>
                      <span className="text-xs font-medium text-amber-800">+{r.minutes} min</span>
                    </div>
                    {r.message && <p className="text-xs text-slate-600">&ldquo;{r.message}&rdquo;</p>}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={runAction.isPending}
                        onClick={() => runAction.mutate({ path: `/staff/late-requests/${r.id}/decision`, body: { approve: true } })}
                        className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-3 py-1 text-xs font-medium text-white hover:bg-teal-600"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                      <button
                        type="button"
                        disabled={runAction.isPending}
                        onClick={() => runAction.mutate({ path: `/staff/late-requests/${r.id}/decision`, body: { approve: false } })}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Pause className="h-3.5 w-3.5" /> Decline
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {activity && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="text-sm font-semibold text-navy-900">Your last 24 hours</h2>
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-lg bg-slate-50 p-2.5">
                  <p className="text-xs text-slate-500">Completed</p>
                  <p className="text-lg font-bold text-navy-900">{activity.completed}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5">
                  <p className="text-xs text-slate-500">Avg service</p>
                  <p className="text-lg font-bold text-navy-900">
                    {activity.avg_service_minutes != null
                      ? activity.avg_service_minutes < 1
                        ? formatElapsed(activity.avg_service_minutes * 60)
                        : `${activity.avg_service_minutes}m`
                      : "—"}
                  </p>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5">
                  <p className="text-xs text-slate-500">No-shows</p>
                  <p className="text-lg font-bold text-navy-900">{activity.no_shows}</p>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
