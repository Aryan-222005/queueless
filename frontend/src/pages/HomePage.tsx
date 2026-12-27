import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Clock, Heart, Info, Loader2, LocateFixed, MapPin, Search, Users } from "lucide-react";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";
import { IndustryIcon } from "../components/Brand";
import { TokenStatusBadge } from "../components/StatusBadge";
import { formatDistance } from "../features/arrival/arrival";
import type { MetaResponse, OrganizationItem, ServiceItem, ShortcutItem, TokenView } from "../types/api";

const CATEGORIES = [
  { key: "", label: "All" },
  { key: "HOSPITAL", label: "Hospitals" },
  { key: "BANK", label: "Banks" },
  { key: "UNIVERSITY", label: "Universities" },
  { key: "GOVERNMENT", label: "Government" },
  { key: "OTHER", label: "Other" },
];

export function HomePage() {
  const { user, pendingQueueId, setPendingQueueId } = useAuthStore();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [category, setCategory] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sort, setSort] = useState<"name" | "distance" | "wait">("name");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  const [selectedQueueId, setSelectedQueueId] = useState<string | null>(pendingQueueId);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const idemKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const { data: meta } = useQuery({
    queryKey: ["meta"],
    queryFn: () => api<MetaResponse>("/meta"),
    staleTime: 5 * 60_000,
  });

  const { data: activeData } = useQuery({
    queryKey: ["tokens-active"],
    queryFn: () => api<{ items: TokenView[] }>("/tokens/active"),
    enabled: Boolean(user),
    refetchInterval: 20_000,
  });

  const { data: shortcuts } = useQuery({
    queryKey: ["shortcuts"],
    queryFn: () => api<{ favourites: ShortcutItem[]; recent: ShortcutItem[] }>("/me/shortcuts"),
    enabled: Boolean(user),
  });

  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (category) p.set("type", category);
    if (debouncedQuery) p.set("q", debouncedQuery);
    p.set("sort", sort);
    if (coords) {
      p.set("lat", String(coords.lat));
      p.set("lng", String(coords.lng));
    }
    return p.toString();
  }, [category, debouncedQuery, sort, coords]);

  const { data: orgsData, isLoading, error } = useQuery({
    queryKey: ["organizations", params],
    queryFn: () => api<{ items: OrganizationItem[] }>(`/organizations?${params}`),
  });

  const favSet = useMemo(() => new Set((shortcuts?.favourites || []).map((f) => f.service_id)), [shortcuts]);

  const toggleFav = useMutation({
    mutationFn: async (serviceId: string) => {
      if (favSet.has(serviceId)) {
        await api(`/me/favourites/${serviceId}`, { method: "DELETE" });
      } else {
        await api(`/me/favourites/${serviceId}`, { method: "PUT" });
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shortcuts"] }),
  });

  const bookMutation = useMutation({
    mutationFn: async (queueId: string) => {
      if (!idemKeyRef.current) {
        idemKeyRef.current = `${queueId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      }
      return api<TokenView>("/tokens", {
        method: "POST",
        body: { queue_id: queueId },
        headers: { "Idempotency-Key": idemKeyRef.current },
      });
    },
    onSuccess: (tok) => {
      idemKeyRef.current = null;
      setPendingQueueId(null);
      setBookingError(null);
      qc.invalidateQueries({ queryKey: ["tokens-active"] });
      qc.invalidateQueries({ queryKey: ["organizations"] });
      navigate(`/token/${tok.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "already_in_queue" && err.details?.token_id) {
        idemKeyRef.current = null;
        navigate(`/token/${err.details.token_id}`);
        return;
      }
      setBookingError(err instanceof ApiError ? err.message : "Could not join queue. Please try again.");
    },
  });

  const handleBook = (queueId: string) => {
    setBookingError(null);
    if (!user) {
      setPendingQueueId(queueId);
      navigate("/login");
      return;
    }
    bookMutation.mutate(queueId);
  };

  // Auto-select preserved queue after first-time login/register
  useEffect(() => {
    if (user && pendingQueueId) {
      setSelectedQueueId(pendingQueueId);
    }
  }, [user, pendingQueueId]);

  const requestNearby = () => {
    setLocError(null);
    if (!navigator.geolocation) {
      setLocError("Geolocation is not supported in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setSort("distance");
      },
      () => setLocError("Location permission declined. You can still browse and book all services."),
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  const activeTokens = activeData?.items || [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-6">
      {/* Active token immediate banner */}
      {activeTokens.length > 0 && (
        <section aria-label="Active tokens" className="space-y-2">
          {activeTokens.map((t) => (
            <Link
              key={t.id}
              to={`/token/${t.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/80 px-4 py-3.5 hover:bg-teal-50 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xl font-bold tracking-tight text-navy-900">{t.token_number}</span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-navy-900 truncate">
                    {t.service.name} · {t.organization.name}
                  </p>
                  <p className="text-xs text-slate-600">
                    {t.status === "WAITING"
                      ? `${t.people_ahead} ahead · ${t.estimated_wait_minutes != null ? `~${t.estimated_wait_minutes} min wait` : "Estimate pending"}`
                      : t.counter
                      ? `Proceed to ${t.counter}`
                      : "Active token"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <TokenStatusBadge status={t.status} />
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-800">
                  Open live tracker <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </Link>
          ))}
        </section>
      )}

      {/* Search & header */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-navy-900">Find a service</h1>
            <p className="text-sm text-slate-600">
              Select a service below and tap <strong>Get Token</strong> — no extra checkout pages.
            </p>
          </div>
          <button
            type="button"
            onClick={requestNearby}
            className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <LocateFixed className="h-3.5 w-3.5 text-teal-700" />
            {coords ? "Sorted by distance" : "Nearby registered venues"}
          </button>
        </div>

        {locError && <p className="text-xs text-slate-600">{locError}</p>}

        {/* Search + Sort */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search services, doctors, departments, or venues…"
              aria-label="Search services"
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-navy-900 placeholder:text-slate-400"
            />
          </div>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as any)}
            aria-label="Sort organizations"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700"
          >
            <option value="name">Sort: Name</option>
            <option value="wait">Sort: Shortest wait</option>
            <option value="distance" disabled={!coords}>Sort: Nearest {coords ? "" : "(enable location)"}</option>
          </select>
        </div>

        {/* Category filter bar (Interaction 1) */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Organization categories">
          {CATEGORIES.map((c) => {
            const active = category === c.key;
            return (
              <button
                key={c.key || "all"}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(c.key)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
                }`}
              >
                {c.key && <IndustryIcon type={c.key} className="h-3.5 w-3.5" />}
                {c.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Quick repeat: Favourites + Recent */}
      {user && ((shortcuts?.favourites.length ?? 0) > 0 || (shortcuts?.recent.length ?? 0) > 0) && !debouncedQuery && !category && (
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Quick repeat</h2>
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {[...(shortcuts?.favourites || []), ...(shortcuts?.recent || [])]
              .filter((item, idx, arr) => arr.findIndex((x) => x.queue_id === item.queue_id) === idx)
              .slice(0, 4)
              .map((s) => (
                <div
                  key={s.queue_id}
                  className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 min-w-[240px]"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-navy-900 truncate">{s.name}</p>
                    <p className="text-xs text-slate-500 truncate">{s.organization}</p>
                  </div>
                  <button
                    type="button"
                    disabled={bookMutation.isPending}
                    onClick={() => handleBook(s.queue_id)}
                    className="shrink-0 rounded-md bg-teal-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-teal-600 disabled:opacity-50"
                  >
                    Get Token
                  </button>
                </div>
              ))}
          </div>
        </section>
      )}

      {bookingError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {bookingError}
        </div>
      )}

      {/* Registered organizations list */}
      {isLoading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-40 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-white p-6 text-sm text-red-700">
          Could not load registered organizations. Please refresh.
        </div>
      ) : !orgsData?.items.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-2">
          <p className="text-sm font-medium text-navy-900">No matching services found</p>
          <p className="text-xs text-slate-500">Try clearing your search filter or choosing another category.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {orgsData.items.map((org) => {
            const industry = meta?.industries[org.type];
            return (
              <article key={org.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                {/* Org header */}
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        <IndustryIcon type={org.type} className="h-3.5 w-3.5 text-teal-700" />
                        {industry?.short || org.type}
                      </span>
                      {org.is_demo && (
                        <span className="rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-500">
                          Demo venue
                        </span>
                      )}
                      <span className={`text-xs font-medium ${org.open_now ? "text-emerald-700" : "text-slate-500"}`}>
                        {org.open_now ? "● Open" : "● Closed"}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-navy-900">{org.name}</h2>
                    <p className="flex items-center gap-1.5 text-xs text-slate-500">
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span>{org.locality || org.address}</span>
                      {org.straight_line_distance_m != null && (
                        <span>· ~{formatDistance(org.straight_line_distance_m)} straight-line</span>
                      )}
                    </p>
                  </div>
                </div>

                {/* Industry notice (e.g. Hospital non-emergency disclaimer) */}
                {industry?.notice && (
                  <div className="flex items-start gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2 text-xs text-slate-600">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>{industry.notice}</span>
                  </div>
                )}

                {/* Inline selectable services (Interaction 2 -> Interaction 3: Get Token) */}
                <ul className="divide-y divide-slate-100">
                  {org.services.map((svc: ServiceItem) => {
                    const isSelected = selectedQueueId === svc.queue_id;
                    const s = svc.summary;
                    const unavailable = s.status !== "OPEN" || s.capacity_remaining <= 0;
                    const isFav = favSet.has(svc.service_id);
                    return (
                      <li key={svc.service_id} className={isSelected ? "bg-teal-50/40" : ""}>
                        <div className="flex items-center justify-between gap-3 px-5 py-3.5">
                          <button
                            type="button"
                            onClick={() => {
                              idemKeyRef.current = null;
                              setBookingError(null);
                              setSelectedQueueId(isSelected ? null : svc.queue_id);
                            }}
                            aria-expanded={isSelected}
                            className="flex-1 text-left min-w-0"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-navy-900">{svc.name}</span>
                              <span className="text-xs text-slate-500">{svc.department}</span>
                              {svc.config.provider_name && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">
                                  {svc.config.provider_name}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                              <span className="inline-flex items-center gap-1">
                                <Users className="h-3.5 w-3.5" /> {s.waiting} waiting
                              </span>
                              <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                                <Clock className="h-3.5 w-3.5 text-teal-700" />
                                {s.estimated_wait_minutes != null
                                  ? `Est. ${s.estimated_wait_minutes} min`
                                  : s.status === "PAUSED"
                                  ? "Queue paused"
                                  : s.status === "CLOSED"
                                  ? "Closed"
                                  : "No open counter"}
                              </span>
                              {svc.config.documents_hint && (
                                <span className="text-slate-500">Bring: {svc.config.documents_hint}</span>
                              )}
                            </div>
                          </button>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {user && (
                              <button
                                type="button"
                                aria-label={isFav ? "Remove from favourites" : "Save to favourites"}
                                onClick={() => toggleFav.mutate(svc.service_id)}
                                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-slate-100 ${
                                  isFav ? "text-teal-700" : "text-slate-400"
                                }`}
                              >
                                <Heart className="h-4 w-4" fill={isFav ? "currentColor" : "none"} />
                              </button>
                            )}
                            {!isSelected && (
                              <button
                                type="button"
                                onClick={() => {
                                  idemKeyRef.current = null;
                                  setBookingError(null);
                                  setSelectedQueueId(svc.queue_id);
                                }}
                                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-navy-900 hover:bg-slate-50"
                              >
                                Select
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Inline booking bar (Interaction 3: Get Token) */}
                        {isSelected && (
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-teal-100 bg-teal-50/70 px-5 py-3">
                            <div className="text-xs text-slate-700 space-y-0.5">
                              <p>
                                {svc.location_note ? `${svc.location_note} · ` : ""}
                                {s.open_counters} active {industry?.counter || "counter"}(s) · {s.check_in_buffer} min check-in buffer
                              </p>
                              <p className="text-slate-500">
                                {s.now_serving.length > 0 ? `Now serving: ${s.now_serving.join(", ")}` : "All waiting times are estimates."}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={unavailable || bookMutation.isPending}
                              onClick={() => handleBook(svc.queue_id)}
                              className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
                            >
                              {bookMutation.isPending ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" /> Generating token…
                                </>
                              ) : unavailable ? (
                                s.capacity_remaining <= 0 ? "Queue full" : "Unavailable"
                              ) : user ? (
                                "Get Token"
                              ) : (
                                "Sign in & Get Token"
                              )}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
