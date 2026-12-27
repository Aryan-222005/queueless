import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bell,
  Clock,
  ExternalLink,
  LocateFixed,
  MapPin,
  Phone,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api, ApiError } from "../services/api";
import { useQueueSocket } from "../services/ws";
import { ArrivalPlanBanner, TokenStatusBadge } from "../components/StatusBadge";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { calculateArrivalPlan, formatClock, formatDistance, formatDuration, osmDirectionsUrl } from "../features/arrival/arrival";
import { useLocationStore } from "../stores/location";
import type { MetaResponse, RouteEstimate, TokenView } from "../types/api";

const RouteMap = lazy(() => import("../features/arrival/RouteMap"));

export function ActiveTokenPage() {
  const { tokenId } = useParams<{ tokenId: string }>();
  const qc = useQueryClient();
  const globalLoc = useLocationStore((s) => s.location);

  // Arrival assistant state (never calls routing on queue events — only on origin/profile/manual refresh)
  const [origin, setOrigin] = useState<{ lat: number; lng: number } | null>(() =>
    globalLoc ? { lat: globalLoc.lat, lng: globalLoc.lng } : null
  );
  const [profile, setProfile] = useState<"driving" | "walking" | "cycling">("driving");
  const [safetyBufferMin, setSafetyBufferMin] = useState<number>(5);
  const [routeData, setRouteData] = useState<RouteEstimate | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [locNotice, setLocNotice] = useState<string | null>(null);
  const [manualMinutes, setManualMinutes] = useState<string>("");
  const [nowTick, setNowTick] = useState(() => new Date());
  const [lastUpdated, setLastUpdated] = useState(() => new Date());

  // Modals / forms
  const [cancelOpen, setCancelOpen] = useState(false);
  const [lateOpen, setLateOpen] = useState(false);
  const [lateMinutes, setLateMinutes] = useState(10);
  const [lateMsg, setLateMsg] = useState("");
  const [lateError, setLateError] = useState<string | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const lastOriginRef = useRef<{ lat: number; lng: number } | null>(null);

  const { data: meta } = useQuery({
    queryKey: ["meta"],
    queryFn: () => api<MetaResponse>("/meta"),
    staleTime: 5 * 60_000,
  });

  const {
    data: token,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["token", tokenId],
    queryFn: async () => {
      const res = await api<TokenView>(`/tokens/${tokenId}`);
      setLastUpdated(new Date());
      return res;
    },
    enabled: Boolean(tokenId),
    refetchInterval: 30_000, // fallback polling if WS drops
  });

  // Refresh clock every 15 s so countdowns and staleness indicators stay accurate
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Stop any GPS watch when token is no longer active or component unmounts
  useEffect(() => {
    if (token && !token.active && watchIdRef.current !== null) {
      navigator.geolocation?.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation?.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [token]);

  const queueIds = useMemo(() => (token?.active ? [token.queue.id] : []), [token?.active, token?.queue.id]);

  const handleWsEvent = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["token", tokenId] });
    qc.invalidateQueries({ queryKey: ["notifications-count"] });
  }, [qc, tokenId]);

  const wsStatus = useQueueSocket(queueIds, handleWsEvent, () => refetch());

  // Fetch route from backend provider
  const fetchRoute = useCallback(
    async (orig: { lat: number; lng: number }, mode: "driving" | "walking" | "cycling") => {
      if (!tokenId) return;
      setRouteLoading(true);
      try {
        const res = await api<RouteEstimate>("/routing/estimate", {
          method: "POST",
          body: { token_id: tokenId, origin_lat: orig.lat, origin_lng: orig.lng, profile: mode },
        });
        setRouteData(res);
      } catch {
        setRouteData({ available: false, reason: "network_error" });
      } finally {
        setRouteLoading(false);
      }
    },
    [tokenId]
  );

  useEffect(() => {
    if (origin && token?.active) {
      fetchRoute(origin, profile);
    }
  }, [origin, profile, token?.active, fetchRoute]);

  // Determine effective travel duration (manual entry overrides unavailable route or user preference)
  const parsedManual = manualMinutes.trim() !== "" && !Number.isNaN(Number(manualMinutes)) ? Number(manualMinutes) : null;
  const effectiveTravelMin = useMemo(() => {
    if (parsedManual !== null && parsedManual >= 0) return parsedManual;
    if (routeData?.available && routeData.duration_s != null) return Math.round(routeData.duration_s / 60);
    return null;
  }, [parsedManual, routeData]);

  // Share only travel duration (no coordinates) with backend so worker can send departure alerts
  useEffect(() => {
    if (!tokenId || !token?.active) return;
    const t = window.setTimeout(() => {
      api(`/tokens/${tokenId}/arrival-plan`, {
        method: "POST",
        body: { travel_minutes: effectiveTravelMin },
      }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(t);
  }, [tokenId, token?.active, effectiveTravelMin]);

  const routeAgeMin = routeData?.computed_at
    ? Math.floor((nowTick.getTime() - new Date(routeData.computed_at).getTime()) / 60_000)
    : null;
  const routeStale = routeAgeMin !== null && routeAgeMin >= 5 && parsedManual === null;

  // Keep origin synced if user updates/confirms location from navbar
  useEffect(() => {
    if (globalLoc) {
      setOrigin({ lat: globalLoc.lat, lng: globalLoc.lng });
    }
  }, [globalLoc]);

  // Instant local arrival calculation on every queue/time/safety-buffer change
  const arrival = useMemo(() => {
    if (!token || token.status !== "WAITING") return null;
    return calculateArrivalPlan(
      nowTick,
      token.estimated_wait_minutes,
      effectiveTravelMin,
      token.queue.check_in_buffer,
      safetyBufferMin,
      token.people_ahead
    );
  }, [token, nowTick, effectiveTravelMin, safetyBufferMin]);

  // Expiring HMAC check-in code (zero PII) for QR / counter verification
  const { data: checkinCode, refetch: refetchCheckinCode } = useQuery({
    queryKey: ["token-checkin-code", tokenId],
    queryFn: () =>
      api<{ token_id: string; token_number: string; code: string; expires_in_seconds: number }>(
        `/tokens/${tokenId}/checkin-code`
      ),
    enabled: Boolean(tokenId && token && (token.status === "CALLED" || token.status === "WAITING")),
    refetchInterval: 4 * 60_000,
    staleTime: 60_000,
  });

  // Optional native browser Notification when token transitions to CALLED (zero paid services)
  const prevStatusRef = useRef<string | null>(null);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );
  useEffect(() => {
    if (!token) return;
    if (prevStatusRef.current && prevStatusRef.current !== "CALLED" && token.status === "CALLED") {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification(`Token ${token.token_number} Called`, {
            body: `Proceed to ${token.counter || "the service counter"} at ${token.organization.name}.`,
          });
        } catch {
          // ignore if browser blocks constructor
        }
      }
    }
    prevStatusRef.current = token.status;
  }, [token]);

  const requestLocation = () => {
    setLocNotice(null);
    if (!navigator.geolocation) {
      setLocNotice("Browser geolocation is unavailable. Click on the map or enter your travel time below.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = { lat: Number(pos.coords.latitude.toFixed(5)), lng: Number(pos.coords.longitude.toFixed(5)) };
        lastOriginRef.current = next;
        setOrigin(next);
        setManualMinutes("");
      },
      () => {
        setLocNotice("Location permission declined. Click anywhere on the map to pick a starting point, or enter travel minutes manually.");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 }
    );
  };

  const cancelMutation = useMutation({
    mutationFn: () => api<TokenView>(`/tokens/${tokenId}/cancel`, { method: "POST" }),
    onSuccess: (updated) => {
      qc.setQueryData(["token", tokenId], updated);
      qc.invalidateQueries({ queryKey: ["tokens-active"] });
      setCancelOpen(false);
    },
  });

  const lateMutation = useMutation({
    mutationFn: () =>
      api(`/tokens/${tokenId}/late-requests`, {
        method: "POST",
        body: { minutes: lateMinutes, message: lateMsg.trim() || null },
      }),
    onSuccess: () => {
      setLateOpen(false);
      setLateError(null);
      refetch();
    },
    onError: (err) => {
      setLateError(err instanceof ApiError ? err.message : "Could not send request.");
    },
  });

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 space-y-4">
        <div className="h-44 animate-pulse rounded-xl bg-white border border-slate-200" />
        <div className="h-64 animate-pulse rounded-xl bg-white border border-slate-200" />
      </div>
    );
  }

  if (error || !token) {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center space-y-4">
        <p className="text-base font-semibold text-navy-900">Token not found</p>
        <Link to="/app" className="inline-block rounded-lg bg-navy-900 px-4 py-2 text-sm text-white">
          Back to services
        </Link>
      </div>
    );
  }

  const tz = token.organization.timezone;
  const profiles = meta?.routing.profiles || ["driving"];
  const allowLateReq = token.organization.late_policy?.allow_extension_requests !== false;
  const maxExt = token.organization.late_policy?.max_extension_minutes ?? 15;
  const externalMapUrl = token.destination
    ? osmDirectionsUrl(origin, { lat: token.destination.latitude, lng: token.destination.longitude }, profile)
    : null;

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 space-y-5">
      {/* Top bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-navy-900">
          <ArrowLeft className="h-4 w-4" /> Services
        </Link>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          {token.active && notifPerm === "default" && (
            <button
              type="button"
              onClick={async () => {
                if (typeof Notification !== "undefined") {
                  const res = await Notification.requestPermission();
                  setNotifPerm(res);
                }
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Bell className="h-3 w-3 text-teal-700" /> Browser alerts
            </button>
          )}
          {token.active && (
            <span className="inline-flex items-center gap-1">
              {wsStatus === "connected" ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-600" /> Live
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-amber-600" /> {wsStatus === "reconnecting" ? "Reconnecting…" : "Polling"}
                </>
              )}
            </span>
          )}
          <span>· Updated {formatClock(lastUpdated)}</span>
        </div>
      </div>

      {/* 1. Primary Token Card (above the map on mobile) */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Your token</p>
            <h1 className="mt-0.5 text-4xl font-bold tracking-tight text-navy-900">{token.token_number}</h1>
            <p className="mt-1 text-sm font-medium text-slate-800">{token.service.name}</p>
            <p className="text-xs text-slate-500">
              {token.organization.name} · {token.department.name}
              {token.service.config.provider_name ? ` · ${token.service.config.provider_name}` : ""}
            </p>
          </div>
          <TokenStatusBadge status={token.status} />
        </div>

        {/* Called / Serving prominence */}
        {token.status === "CALLED" && (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950 space-y-2.5">
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                It&apos;s your turn — proceed to {token.counter || "the service counter"}.
              </p>
              {token.grace_deadline && (
                <p className="text-xs">
                  Please report by <strong>{formatClock(new Date(token.grace_deadline), tz)}</strong> to avoid a no-show.
                </p>
              )}
            </div>
            {checkinCode && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs text-slate-700">
                <div className="flex items-center gap-2 min-w-0">
                  <QrCode className="h-5 w-5 shrink-0 text-navy-900" />
                  <div className="min-w-0">
                    <p className="font-semibold text-navy-900">Expiring Check-in Code (5 min TTL, no PII)</p>
                    <p className="font-mono text-[11px] text-teal-800 break-all">{checkinCode.code}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => refetchCheckinCode()}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3 w-3" /> Refresh
                </button>
              </div>
            )}
          </div>
        )}

        {token.status === "SERVING" && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 font-medium">
            Currently being served at {token.counter || "counter"}.
          </div>
        )}

        {/* 2. Key queue & timing metrics */}
        {token.status === "WAITING" && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">People ahead</p>
                <p className="mt-0.5 text-xl font-bold text-navy-900">{token.people_ahead}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Est. queue wait</p>
                <p className="mt-0.5 text-xl font-bold text-navy-900">
                  {token.estimated_wait_minutes != null ? formatDuration(token.estimated_wait_minutes) : "—"}
                </p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Est. travel</p>
                <p className="mt-0.5 text-xl font-bold text-navy-900">
                  {effectiveTravelMin != null ? formatDuration(effectiveTravelMin) : "—"}
                </p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Now serving</p>
                <p className="mt-0.5 text-base font-semibold text-navy-900 truncate">
                  {token.now_serving.length > 0 ? token.now_serving.join(", ") : "—"}
                </p>
              </div>
            </div>

            {token.estimate_unavailable_reason && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Waiting-time estimate is currently unavailable ({token.estimate_unavailable_reason.replaceAll("_", " ")}). Your place in line is preserved.
              </p>
            )}

            {/* 3. Departure & reporting times (with travel safety buffer — not live traffic) */}
            {arrival && (
              <div className="space-y-3">
                <ArrivalPlanBanner status={arrival.status} message={arrival.message} />

                <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-200 p-3.5 text-center">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Leave by</p>
                    <p className="mt-0.5 text-lg font-bold text-navy-900">{formatClock(arrival.leaveBy, tz)}</p>
                  </div>
                  <div className="border-x border-slate-100">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Report by</p>
                    <p className="mt-0.5 text-lg font-bold text-navy-900">{formatClock(arrival.reportBy, tz)}</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Expected turn</p>
                    <p className="mt-0.5 text-lg font-bold text-navy-900">{formatClock(arrival.expectedServiceAt, tz)}</p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-slate-600 rounded-lg bg-slate-50 p-3">
                  <div>
                    <span className="text-slate-500 block">Base travel</span>
                    <strong className="text-navy-900">{formatDuration(arrival.baseTravelMinutes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Adjusted (+{arrival.safetyBufferMinutes}m buffer)</span>
                    <strong className="text-navy-900">{formatDuration(arrival.adjustedTravelMinutes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Check-in buffer</span>
                    <strong className="text-navy-900">{arrival.checkInBufferMinutes} min</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">
                      {arrival.potentialLatenessMinutes != null ? "Potential lateness" : "Until departure"}
                    </span>
                    <strong className={arrival.potentialLatenessMinutes != null ? "text-red-700" : "text-navy-900"}>
                      {arrival.potentialLatenessMinutes != null
                        ? `+${formatDuration(arrival.potentialLatenessMinutes)}`
                        : arrival.timeUntilDepartureMinutes != null
                        ? formatDuration(arrival.timeUntilDepartureMinutes)
                        : "—"}
                    </strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <label className="inline-flex items-center gap-1.5">
                    <span>Travel safety buffer:</span>
                    <select
                      aria-label="Travel safety buffer"
                      value={safetyBufferMin}
                      onChange={(e) => setSafetyBufferMin(Number(e.target.value))}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-navy-900"
                    >
                      {[0, 5, 10, 15, 20].map((m) => (
                        <option key={m} value={m}>+{m} min</option>
                      ))}
                    </select>
                  </label>
                  <span>Buffered OSRM estimate — does not include live traffic.</span>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* 4. Smart Arrival Assistant & Map (inline, never blocks token card) */}
      {token.active && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-navy-900">Smart Arrival Assistant</h2>
              <p className="text-xs text-slate-500">
                Use GPS, click a starting point on the map, or enter your travel time manually.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={requestLocation}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-600"
              >
                <LocateFixed className="h-3.5 w-3.5" /> Use my location
              </button>
              {origin && (
                <button
                  type="button"
                  onClick={() => fetchRoute(origin, profile)}
                  disabled={routeLoading}
                  aria-label="Refresh route"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${routeLoading ? "animate-spin" : ""}`} /> Refresh
                </button>
              )}
            </div>
          </div>

          {locNotice && <p className="text-xs text-slate-600">{locNotice}</p>}

          {/* Travel mode + manual fallback row */}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {profiles.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setProfile(p);
                    setManualMinutes("");
                  }}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium capitalize ${
                    profile === p && parsedManual === null
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="manual-travel" className="text-xs text-slate-600">
                Or manual travel (min):
              </label>
              <input
                id="manual-travel"
                type="number"
                min={0}
                max={300}
                placeholder="e.g. 15"
                value={manualMinutes}
                onChange={(e) => setManualMinutes(e.target.value)}
                className="w-20 rounded-md border border-slate-300 px-2 py-1 text-xs text-navy-900"
              />
            </div>
          </div>

          {/* Route feedback / transparency */}
          {routeData && !routeData.available && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
              <p className="font-medium">Routing is currently unavailable ({routeData.reason?.replaceAll("_", " ")}).</p>
              <p>
                You can still track your queue and enter your estimated travel duration manually above.
                {routeData.straight_line_distance_m != null && (
                  <> Approximate straight-line distance: {formatDistance(routeData.straight_line_distance_m)} (not road distance).</>
                )}
              </p>
            </div>
          )}

          {routeData?.available && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Distance: <strong>{formatDistance(routeData.distance_m)}</strong>
                </span>
                <span>
                  Est. duration: <strong>{formatDuration((routeData.duration_s || 0) / 60)}</strong> ({routeData.profile})
                </span>
                {routeData.is_simulated && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                    Simulated routing mode (not live GPS/traffic)
                  </span>
                )}
                {!routeData.is_simulated && !routeData.traffic_aware && (
                  <span className="text-slate-500">Standard OSRM estimate (not live traffic)</span>
                )}
              </div>
              {routeStale && (
                <span className="font-medium text-amber-800">Updated {routeAgeMin}m ago — consider refreshing</span>
              )}
            </div>
          )}

          {/* Lazy-loaded Leaflet map */}
          {token.destination ? (
            <Suspense fallback={<div className="h-64 rounded-lg bg-slate-100 animate-pulse" />}>
              <RouteMap
                destination={token.destination}
                destinationLabel={token.organization.name}
                origin={origin}
                geometry={routeData?.available ? routeData.geometry || null : null}
                isSimulated={routeData?.is_simulated}
                onSelectOrigin={(lat, lng) => {
                  setOrigin({ lat, lng });
                  setManualMinutes("");
                }}
              />
            </Suspense>
          ) : (
            <p className="text-xs text-slate-500">Destination coordinates are not configured for this venue.</p>
          )}

          {/* Non-map textual destination details + external nav */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
            <div className="space-y-0.5">
              <p className="flex items-center gap-1.5 font-medium text-navy-900">
                <MapPin className="h-3.5 w-3.5 text-teal-700" /> {token.organization.address}
              </p>
              {token.department.location_note && <p className="pl-5 text-slate-500">{token.department.location_note}</p>}
            </div>
            {externalMapUrl && (
              <a
                href={externalMapUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-teal-700 hover:underline"
              >
                Open in OpenStreetMap <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </section>
      )}

      {/* 5. Running-late assistance & Token actions */}
      {token.active && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-navy-900">Need help or running late?</h2>

          {token.late_request && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
              Extension request ({token.late_request.minutes} min): <strong>{token.late_request.status}</strong>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {allowLateReq && ["WAITING", "CALLED"].includes(token.status) && !token.late_request && (
              <button
                type="button"
                onClick={() => setLateOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-navy-900 hover:bg-slate-50"
              >
                <Clock className="h-3.5 w-3.5" /> Request extra time (up to {maxExt} min)
              </button>
            )}
            {token.organization.contact_phone && (
              <a
                href={`tel:${token.organization.contact_phone}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Phone className="h-3.5 w-3.5" /> Call desk ({token.organization.contact_phone})
              </a>
            )}
            {["WAITING", "CALLED", "CHECKED_IN"].includes(token.status) && (
              <button
                type="button"
                onClick={() => setCancelOpen(true)}
                className="ml-auto rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
              >
                Cancel token
              </button>
            )}
          </div>

          {lateOpen && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <p className="text-xs text-slate-600">
                Staff review all extension requests to keep the queue fair. Submitting a request does not change your queue priority.
              </p>
              {lateError && <p className="text-xs text-red-700">{lateError}</p>}
              <div className="flex flex-wrap gap-3">
                <div>
                  <label htmlFor="ext-min" className="block text-xs font-medium text-slate-700">Extra minutes</label>
                  <input
                    id="ext-min"
                    type="number"
                    min={1}
                    max={maxExt}
                    value={lateMinutes}
                    onChange={(e) => setLateMinutes(Number(e.target.value))}
                    className="mt-1 w-24 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div className="flex-1 min-w-[200px]">
                  <label htmlFor="ext-msg" className="block text-xs font-medium text-slate-700">Note for desk (optional)</label>
                  <input
                    id="ext-msg"
                    type="text"
                    maxLength={200}
                    placeholder="e.g. Delayed in traffic, 5 min away"
                    value={lateMsg}
                    onChange={(e) => setLateMsg(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={lateMutation.isPending}
                  onClick={() => lateMutation.mutate()}
                  className="rounded-lg bg-navy-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-navy-800 disabled:opacity-50"
                >
                  {lateMutation.isPending ? "Sending…" : "Send request"}
                </button>
                <button
                  type="button"
                  onClick={() => setLateOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <ConfirmDialog
        open={cancelOpen}
        title={`Cancel token ${token.token_number}?`}
        description="You will give up your current place in line and will need to join again if you still need this service."
        confirmLabel="Cancel token"
        danger
        busy={cancelMutation.isPending}
        onConfirm={() => cancelMutation.mutate()}
        onClose={() => setCancelOpen(false)}
      />
    </div>
  );
}
