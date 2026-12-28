import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Building,
  Clock,
  ExternalLink,
  FlaskConical,
  Globe,
  Heart,
  Info,
  List,
  Loader2,
  Map as MapIcon,
  MapPin,
  Navigation,
  Phone,
  Search,
  Users,
  X,
} from "lucide-react";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";
import { useLocationStore } from "../stores/location";
import { IndustryIcon } from "../components/Brand";
import { TokenStatusBadge } from "../components/StatusBadge";
import { formatDistance, formatDuration, osmDirectionsUrl, preBookingWarning } from "../features/arrival/arrival";
import type {
  DiscoveryPlace,
  MetaResponse,
  OrganizationItem,
  RouteEstimate,
  ServiceItem,
  ShortcutItem,
  TokenView,
} from "../types/api";

const DiscoveryMap = lazy(() => import("../components/DiscoveryMap"));
const RouteMap = lazy(() => import("../features/arrival/RouteMap"));

const CATEGORIES = [
  { key: "", label: "All", accent: "border-slate-200 bg-white text-slate-700" },
  { key: "HEALTHCARE", label: "Healthcare", accent: "border-rose-200/70 bg-rose-50/40 text-rose-900" },
  { key: "BANK", label: "Banking", accent: "border-blue-200/70 bg-blue-50/40 text-blue-900" },
  { key: "GOVERNMENT", label: "Government", accent: "border-amber-200/70 bg-amber-50/40 text-amber-900" },
  { key: "UTILITIES", label: "Utilities", accent: "border-cyan-200/70 bg-cyan-50/40 text-cyan-900" },
  { key: "EDUCATION", label: "Education", accent: "border-indigo-200/70 bg-indigo-50/40 text-indigo-900" },
  { key: "SERVICE_CENTRE", label: "Service Centres", accent: "border-teal-200/70 bg-teal-50/40 text-teal-900" },
];

const SUBCATEGORIES: Record<string, string[]> = {
  HEALTHCARE: ["Hospitals", "Clinics", "Diagnostic centres", "Dental clinics", "Eye care centres", "Pharmacies"],
  BANK: ["Public sector banks", "Private sector banks", "Cooperative banks", "Financial service branches"],
  GOVERNMENT: ["RTO offices", "Aadhaar service centres", "Passport service centres", "Municipal offices", "Tehsil offices", "Citizen service centres"],
  UTILITIES: ["Electricity customer service centres", "Water supply customer service centres", "Gas distribution customer service centres"],
  EDUCATION: ["Universities", "Colleges", "Admission centres", "Educational administrative offices"],
  SERVICE_CENTRE: ["Telecom service centres", "Mobile repair centres", "Electronics service centres", "Automobile service centres", "Authorized product repair centres"],
};

type PlaceSort = "road_distance" | "travel_time" | "straight_line" | "name";

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function HomePage() {
  const { user, pendingQueueId, setPendingQueueId } = useAuthStore();
  const { location, revision, demoMode, travelMode, setDemoMode, setTravelMode, setPickerOpen } = useLocationStore();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [category, setCategory] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [placeSort, setPlaceSort] = useState<PlaceSort>("straight_line");
  const [viewMode, setViewMode] = useState<"list" | "map">("list");
  const [selectedQueueId, setSelectedQueueId] = useState<string | null>(pendingQueueId);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [routePreviews, setRoutePreviews] = useState<Record<string, RouteEstimate>>({});
  const [routeLoadingKey, setRouteLoadingKey] = useState<string | null>(null);
  const idemKeyRef = useRef<string | null>(null);
  const inFlightKeysRef = useRef<Set<string>>(new Set());

  const routeCacheKey = (id: string, mode = travelMode) =>
    location ? `${location.lat.toFixed(4)},${location.lng.toFixed(4)}|${id}|${mode}` : `${id}|${mode}`;

  // Clear active expanded preview when location changes (cached routes remain keyed by origin+dest+mode)
  useEffect(() => {
    setSelectedPlaceId(null);
  }, [location?.lat, location?.lng, revision]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const { data: meta } = useQuery({
    queryKey: ["meta"],
    queryFn: ({ signal }) => api<MetaResponse>("/meta", { signal }),
    staleTime: 5 * 60_000,
  });

  const { data: activeData } = useQuery({
    queryKey: ["tokens-active"],
    queryFn: ({ signal }) => api<{ items: TokenView[] }>("/tokens/active", { signal }),
    enabled: Boolean(user),
    refetchInterval: 20_000,
  });

  const { data: shortcuts } = useQuery({
    queryKey: ["shortcuts"],
    queryFn: ({ signal }) => api<{ favourites: ShortcutItem[]; recent: ShortcutItem[] }>("/me/shortcuts", { signal }),
    enabled: Boolean(user),
  });

  const orgParams = useMemo(() => {
    const p = new URLSearchParams();
    if (category) p.set("type", category);
    if (debouncedQuery) p.set("q", debouncedQuery);
    p.set("sort", location ? (placeSort === "name" ? "name" : "distance") : "name");
    if (location) {
      p.set("lat", String(location.lat));
      p.set("lng", String(location.lng));
    }
    if (demoMode) p.set("include_demo", "true");
    return p.toString();
  }, [category, debouncedQuery, placeSort, location, demoMode]);

  const {
    data: orgsData,
    isLoading: orgsLoading,
    isFetching: orgsFetching,
    error: orgsError,
  } = useQuery({
    queryKey: ["organizations", orgParams, revision],
    queryFn: ({ signal }) => api<{ items: OrganizationItem[] }>(`/organizations?${orgParams}`, { signal }),
  });

  const placesParams = useMemo(() => {
    if (!location) return null;
    const p = new URLSearchParams({
      lat: String(location.lat),
      lng: String(location.lng),
      radius_m: "6000",
    });
    if (category) p.set("type", category);
    if (subcategory) p.set("subcategory", subcategory);
    if (debouncedQuery) p.set("q", debouncedQuery);
    if (revision > 0) p.set("fresh", "true");
    return p.toString();
  }, [location, category, subcategory, debouncedQuery, revision]);

  const {
    data: placesData,
    isLoading: placesLoading,
    isFetching: placesFetching,
    error: placesError,
  } = useQuery({
    queryKey: ["nearby-places", placesParams, revision],
    queryFn: ({ signal }) =>
      api<{ available: boolean; reason?: string; items: DiscoveryPlace[] }>(`/places/nearby?${placesParams}`, { signal }),
    enabled: Boolean(placesParams),
    staleTime: 2 * 60_000,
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

  const loadRoutePreview = async (id: string, destLat: number, destLng: number, mode = travelMode) => {
    if (!location) return;
    const ck = routeCacheKey(id, mode);
    if (routePreviews[ck]?.available || inFlightKeysRef.current.has(ck)) return;
    inFlightKeysRef.current.add(ck);
    setRouteLoadingKey(ck);
    try {
      const res = await api<RouteEstimate>("/routing/preview", {
        method: "POST",
        body: {
          origin_lat: location.lat,
          origin_lng: location.lng,
          dest_lat: destLat,
          dest_lng: destLng,
          profile: mode,
        },
      });
      setRoutePreviews((prev) => ({ ...prev, [ck]: res }));
    } catch {
      setRoutePreviews((prev) => ({ ...prev, [ck]: { available: false, reason: "network_error" } }));
    } finally {
      inFlightKeysRef.current.delete(ck);
      setRouteLoadingKey((cur) => (cur === ck ? null : cur));
    }
  };

  const handleClaimVenue = (place: DiscoveryPlace) => {
    try {
      window.sessionStorage.setItem("queueless_pending_claim_place", JSON.stringify(place));
    } catch {
      // ignore
    }
    navigate("/claim-venue", { state: { place } });
  };

  useEffect(() => {
    if (user && pendingQueueId) {
      setSelectedQueueId(pendingQueueId);
    }
  }, [user, pendingQueueId]);

  // Auto-load route when user switches travel mode while a venue preview is open
  useEffect(() => {
    if (!selectedPlaceId || !location) return;
    const p = (placesData?.items || []).find((item) => item.osm_id === selectedPlaceId);
    if (p) {
      loadRoutePreview(p.osm_id, p.latitude, p.longitude, travelMode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [travelMode, selectedPlaceId]);

  const activeTokens = activeData?.items || [];
  const organizations = useMemo(() => orgsData?.items || [], [orgsData?.items]);

  // Prefer verified participating venues over duplicate discovery-only OSM records
  const rawPlaces = useMemo(() => {
    const verified = organizations.filter((o) => !o.is_demo);
    const verifiedOsmIds = new Set(verified.map((o) => o.osm_id).filter(Boolean));
    const verifiedNames = new Set(verified.map((o) => normName(o.name)));
    return (placesData?.items || []).filter((p) => {
      if (verifiedOsmIds.has(p.osm_id)) return false;
      if (verifiedNames.has(normName(p.name))) return false;
      return true;
    });
  }, [placesData?.items, organizations]);

  const hasAnyRoadEstimate = useMemo(
    () => rawPlaces.some((p) => routePreviews[routeCacheKey(p.osm_id)]?.available),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawPlaces, routePreviews, travelMode, location?.lat, location?.lng]
  );

  const places = useMemo(() => {
    const list = [...rawPlaces];
    if (placeSort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else if (placeSort === "straight_line") {
      list.sort((a, b) => a.straight_line_distance_m - b.straight_line_distance_m);
    } else if (placeSort === "travel_time") {
      list.sort((a, b) => {
        const ra = routePreviews[routeCacheKey(a.osm_id)];
        const rb = routePreviews[routeCacheKey(b.osm_id)];
        const da = ra?.available && ra.duration_s != null ? ra.duration_s : Infinity;
        const db = rb?.available && rb.duration_s != null ? rb.duration_s : Infinity;
        if (da !== db) return da - db;
        return a.straight_line_distance_m - b.straight_line_distance_m;
      });
    } else {
      // road_distance (loaded road routes first, unloaded fall back to straight-line)
      list.sort((a, b) => {
        const ra = routePreviews[routeCacheKey(a.osm_id)];
        const rb = routePreviews[routeCacheKey(b.osm_id)];
        const da = ra?.available && ra.distance_m != null ? ra.distance_m : Infinity;
        const db = rb?.available && rb.distance_m != null ? rb.distance_m : Infinity;
        if (da !== db) return da - db;
        return a.straight_line_distance_m - b.straight_line_distance_m;
      });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawPlaces, placeSort, routePreviews, travelMode, location?.lat, location?.lng]);

  const activeRouteGeometry = selectedPlaceId ? routePreviews[routeCacheKey(selectedPlaceId)]?.geometry || null : null;
  const subcatOptions = SUBCATEGORIES[category] || [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-6">
      {/* Active token sticky banner */}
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
                      ? `${t.people_ahead} ahead · ${
                          t.estimated_wait_minutes != null ? `Est. ${formatDuration(t.estimated_wait_minutes)}` : "Estimate pending"
                        }`
                      : t.counter
                      ? `Proceed to ${t.counter}`
                      : "Active token"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <TokenStatusBadge status={t.status} />
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-800">
                  Live tracker <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </Link>
          ))}
        </section>
      )}

      {/* Header + Controls */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-navy-900">
              {location ? `Nearby services around ${location.label}` : "Find a service"}
            </h1>
            <p className="text-sm text-slate-600">
              {location
                ? `Using your ${location.source} location (${location.lat.toFixed(4)}, ${location.lng.toFixed(4)})${
                    location.accuracyM != null ? ` · ±${location.accuracyM}m` : ""
                  }.`
                : "Set your location to discover nearby real establishments and road travel times, or book directly below."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="View mode">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  viewMode === "list" ? "bg-navy-900 text-white" : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <List className="h-3.5 w-3.5" /> List
              </button>
              <button
                type="button"
                onClick={() => setViewMode("map")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  viewMode === "map" ? "bg-navy-900 text-white" : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <MapIcon className="h-3.5 w-3.5" /> Map
              </button>
            </div>

            <button
              type="button"
              onClick={() => setDemoMode(!demoMode)}
              aria-pressed={demoMode}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                demoMode
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {demoMode ? "Demo mode: ON" : "Try demo venues"}
            </button>

            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100"
            >
              <MapPin className="h-3.5 w-3.5" /> {location ? "Change / refresh location" : "Set my location"}
            </button>
          </div>
        </div>

        {/* Search + Sort */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search hospitals, clinics, pharmacies, banks, colleges, offices…"
              aria-label="Search services"
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-navy-900 placeholder:text-slate-400"
            />
          </div>
          <select
            value={placeSort}
            onChange={(e) => setPlaceSort(e.target.value as PlaceSort)}
            aria-label="Sort establishments"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700"
          >
            <option value="straight_line">Sort: Nearest (straight-line)</option>
            <option value="road_distance">Sort: Road distance (loaded routes first)</option>
            <option value="travel_time">Sort: Travel time (loaded routes first)</option>
            <option value="name">Sort: Name (A–Z)</option>
          </select>
        </div>

        {/* 6 Main Categories (Interaction 1) */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2" role="tablist" aria-label="Organization categories">
          {CATEGORIES.map((c) => {
            const active = category === c.key;
            return (
              <button
                key={c.key || "all"}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setCategory(c.key);
                  setSubcategory("");
                }}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2.5 py-2.5 text-xs font-medium transition-all ${
                  active ? "border-navy-900 bg-navy-900 text-white shadow-sm" : `${c.accent} hover:border-slate-300`
                }`}
              >
                {c.key ? <IndustryIcon type={c.key} className="h-4 w-4" /> : <Building className="h-4 w-4" />}
                <span>{c.label}</span>
              </button>
            );
          })}
        </div>

        {/* Contextual subcategories (optional filter — never adds mandatory booking clicks) */}
        {subcatOptions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Subcategories">
            <button
              type="button"
              onClick={() => setSubcategory("")}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                subcategory === ""
                  ? "border-teal-700 bg-teal-700 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              All {CATEGORIES.find((c) => c.key === category)?.label}
            </button>
            {subcatOptions.map((sub) => (
              <button
                key={sub}
                type="button"
                onClick={() => setSubcategory(subcategory === sub ? "" : sub)}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${
                  subcategory === sub
                    ? "border-teal-700 bg-teal-700 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {sub}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Quick repeat: Favourites + Recent */}
      {user && ((shortcuts?.favourites.length ?? 0) > 0 || (shortcuts?.recent.length ?? 0) > 0) && !debouncedQuery && !category && (
        <section className="space-y-2">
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

      {/* MAP VIEW */}
      {viewMode === "map" &&
        (location ? (
          <Suspense fallback={<div className="h-[420px] rounded-xl bg-slate-100 animate-pulse" />}>
            <DiscoveryMap
              userLocation={location}
              organizations={organizations}
              places={places}
              routeGeometry={activeRouteGeometry}
            />
          </Suspense>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-3">
            <MapPin className="mx-auto h-6 w-6 text-teal-700" />
            <p className="text-sm font-medium text-navy-900">Set your location to view nearby establishments on the map</p>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-600"
            >
              Detect or pick my location
            </button>
          </div>
        ))}

      {/* LIST VIEW */}
      {viewMode === "list" && (
        <div className="space-y-8">
          {/* SECTION A: Participating Verified Partners (+ Demo venues when Demo Mode is ON) */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
                    {demoMode ? "Live-booking venues (includes Demo Mode)" : "Verified participating venues"}
                    {orgsFetching && !orgsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {demoMode
                      ? "Fictional demo venues are explicitly badged and use simulated queues for testing."
                      : "Verified organizations with live staff-managed queues and remote token booking."}
                  </p>
                </div>
              </div>
              <Link to="/register-org" className="text-xs font-medium text-teal-700 hover:underline">
                Register new organization →
              </Link>
            </div>

            {orgsLoading ? (
              <div className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ) : orgsError ? (
              <div className="rounded-xl border border-red-200 bg-white p-4 text-sm text-red-700">
                Could not load participating venues. Please try again.
              </div>
            ) : organizations.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-navy-900">
                    No verified QueueLess partner venues match this filter yet
                  </p>
                  <p className="text-xs text-slate-500">
                    Explore real OpenStreetMap establishments below, claim your venue, or try all 6 fictional Agra demo organizations (Healthcare, Banking, Government, Utilities, Education &amp; Service Centres).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDemoMode(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-700"
                >
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                  Try Demo Booking
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {organizations.map((org) => {
                  const industry = meta?.industries[org.type];
                  const orgRoute = routePreviews[routeCacheKey(`org:${org.id}`)];
                  const travelMin =
                    orgRoute?.available && orgRoute.duration_s != null ? Math.round(orgRoute.duration_s / 60) : null;

                  return (
                    <article key={org.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                              <IndustryIcon type={org.type} className="h-3.5 w-3.5 text-teal-700" />
                              {industry?.short || org.type}
                            </span>
                            {org.is_demo ? (
                              <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                                Demo venue (fictional)
                              </span>
                            ) : (
                              <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                                Verified partner · Live booking
                              </span>
                            )}
                            <span className={`text-xs font-medium ${org.open_now ? "text-emerald-700" : "text-slate-500"}`}>
                              {org.open_now ? "● Open" : "● Closed"}
                            </span>
                          </div>
                          <h3 className="text-base font-semibold text-navy-900">{org.name}</h3>
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3.5 w-3.5 shrink-0" /> {org.locality || org.address}
                            </span>
                            {orgRoute?.available && orgRoute.distance_m != null && travelMin != null ? (
                              <span className="font-medium text-teal-800">
                                · {formatDistance(orgRoute.distance_m)} road · {formatDuration(travelMin)} ({travelMode})
                              </span>
                            ) : (
                              org.straight_line_distance_m != null && (
                                <span>· {formatDistance(org.straight_line_distance_m)} straight-line</span>
                              )
                            )}
                          </p>
                        </div>
                      </div>

                      {industry?.notice && (
                        <div className="flex items-start gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2 text-xs text-slate-600">
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span>{industry.notice}</span>
                        </div>
                      )}

                      <ul className="divide-y divide-slate-100">
                        {org.services.map((svc: ServiceItem) => {
                          const isSelected = selectedQueueId === svc.queue_id;
                          const s = svc.summary;
                          const unavailable = s.status !== "OPEN" || s.booking_available === false || s.capacity_remaining <= 0;
                          const isFav = favSet.has(svc.service_id);
                          const warn = isSelected
                            ? preBookingWarning(s.estimated_wait_minutes, travelMin, s.check_in_buffer)
                            : null;

                          return (
                            <li key={svc.service_id} className={isSelected ? "bg-teal-50/40" : ""}>
                              <div className="flex items-center justify-between gap-3 px-5 py-3.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    idemKeyRef.current = null;
                                    setBookingError(null);
                                    const next = isSelected ? null : svc.queue_id;
                                    setSelectedQueueId(next);
                                    if (next && org.latitude != null && org.longitude != null && !orgRoute) {
                                      loadRoutePreview(`org:${org.id}`, org.latitude, org.longitude);
                                    }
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
                                        ? `Est. ${formatDuration(s.estimated_wait_minutes)}`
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
                                        if (org.latitude != null && org.longitude != null && !orgRoute) {
                                          loadRoutePreview(`org:${org.id}`, org.latitude, org.longitude);
                                        }
                                      }}
                                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-navy-900 hover:bg-slate-50"
                                    >
                                      Select
                                    </button>
                                  )}
                                </div>
                              </div>

                              {isSelected && (
                                <div className="border-t border-teal-100 bg-teal-50/70 px-5 py-3 space-y-2.5">
                                  {warn && (
                                    <div
                                      role="status"
                                      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                                        warn.severity === "high"
                                          ? "border-amber-300 bg-amber-50 text-amber-950"
                                          : "border-orange-200 bg-orange-50 text-orange-900"
                                      }`}
                                    >
                                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                                      <div>
                                        <p className="font-semibold">{warn.title}</p>
                                        <p className="mt-0.5 opacity-90">{warn.message}</p>
                                      </div>
                                    </div>
                                  )}
                                  <div className="flex flex-wrap items-center justify-between gap-3">
                                    <div className="text-xs text-slate-700 space-y-0.5">
                                      <p>
                                        {svc.location_note ? `${svc.location_note} · ` : ""}
                                        {s.open_counters} active {industry?.counter || "counter"}(s) · {s.check_in_buffer} min check-in buffer
                                      </p>
                                      <p className="text-slate-500">
                                        {s.now_serving.length > 0
                                          ? `Now serving: ${s.now_serving.join(", ")}`
                                          : "All waiting and travel times are estimates."}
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
          </section>

          {/* SECTION B: Real-World Nearby Establishments (OpenStreetMap Discovery-Only) */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
                  {location
                    ? `Real establishments near ${location.label} (OpenStreetMap)`
                    : "Nearby real-world establishments (OpenStreetMap)"}
                  {placesFetching && !placesLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />}
                </h2>
                <p className="text-xs text-slate-500">
                  Discovery-only listings from OpenStreetMap — no live queue booking until claimed and verified.
                  {location && (placeSort === "road_distance" || placeSort === "travel_time") && !hasAnyRoadEstimate && (
                    <> Showing straight-line fallback order until you load road ETAs.</>
                  )}
                </p>
              </div>
              {location && (
                <div className="inline-flex items-center gap-1 text-xs">
                  <span className="text-slate-500 mr-1">Route mode:</span>
                  {(["driving", "walking", "cycling"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setTravelMode(m)}
                      className={`rounded-md border px-2 py-1 capitalize font-medium ${
                        travelMode === m
                          ? "border-navy-900 bg-navy-900 text-white"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {!location ? (
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-navy-900">Your location is not set yet</p>
                  <p className="text-xs text-slate-600">
                    Detect your current GPS position (with draggable accuracy pin) or search your locality to load real nearby hospitals, clinics, banks, offices, and road ETAs.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-600"
                >
                  <MapPin className="h-3.5 w-3.5" /> Set &amp; confirm location
                </button>
              </div>
            ) : placesLoading || placesFetching ? (
              <div className="grid gap-3 md:grid-cols-2" aria-busy="true" aria-label="Loading establishments">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
                ))}
              </div>
            ) : placesError || (placesData && !placesData.available) ? (
              <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                OpenStreetMap discovery provider is temporarily unavailable
                {placesData?.reason ? ` (${placesData.reason})` : ""}. Please retry in a moment.
              </div>
            ) : places.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                No matching OpenStreetMap establishments found within 6 km of {location.label}
                {subcategory ? ` in ${subcategory}` : ""}.
              </div>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 items-start">
                {places.map((p, idx) => {
                  const ck = routeCacheKey(p.osm_id);
                  const expanded = selectedPlaceId === p.osm_id;
                  const route = routePreviews[ck];
                  const loadingRoute = routeLoadingKey === ck;
                  const osmDirUrl = osmDirectionsUrl(
                    { lat: location.lat, lng: location.lng },
                    { lat: p.latitude, lng: p.longitude },
                    travelMode
                  );

                  // Place the full-width route preview directly below the selected card's row
                  const selectedIdx = selectedPlaceId ? places.findIndex((x) => x.osm_id === selectedPlaceId) : -1;
                  const rowEndIdx =
                    selectedIdx >= 0 ? Math.min(places.length - 1, selectedIdx % 2 === 0 ? selectedIdx + 1 : selectedIdx) : -1;
                  const showPreviewAfter = selectedIdx >= 0 && idx === rowEndIdx;
                  const previewPlace = showPreviewAfter ? places[selectedIdx] : null;
                  const previewCk = previewPlace ? routeCacheKey(previewPlace.osm_id) : "";
                  const previewRoute = previewPlace ? routePreviews[previewCk] : undefined;
                  const previewLoading = Boolean(previewPlace && routeLoadingKey === previewCk);

                  return (
                    <Fragment key={p.osm_id}>
                      <article
                        className={`rounded-xl border bg-white p-4 space-y-2.5 transition-colors ${
                          expanded ? "border-teal-600 ring-1 ring-teal-200" : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                                <IndustryIcon type={p.type} className="h-3 w-3 text-teal-700" />
                                {p.subcategory || meta?.industries[p.type]?.short || p.type}
                              </span>
                              <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                Discovery only
                              </span>
                            </div>
                            <h3 className="text-sm font-semibold text-navy-900 leading-snug">{p.name}</h3>
                            {p.address && <p className="text-xs text-slate-500 line-clamp-1">{p.address}</p>}
                          </div>

                          {/* Road distance & duration primary when available; straight-line clearly labelled */}
                          <div className="shrink-0 text-right">
                            {route?.available && route.distance_m != null ? (
                              <>
                                <p className="text-xs font-semibold text-teal-800">
                                  {formatDistance(route.distance_m)} road
                                </p>
                                <p className="text-[11px] text-slate-600">
                                  {formatDuration((route.duration_s || 0) / 60)} ({route.profile})
                                </p>
                              </>
                            ) : (
                              <p className="text-xs text-slate-600">
                                {formatDistance(p.straight_line_distance_m)}{" "}
                                <span className="text-[10px] text-slate-400 block">straight-line</span>
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Real OSM metadata — only shown when genuinely present */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                          {p.opening_hours && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3 text-slate-400" /> {p.opening_hours}
                            </span>
                          )}
                          {p.phone && (
                            <a href={`tel:${p.phone}`} className="inline-flex items-center gap-1 text-teal-700 hover:underline">
                              <Phone className="h-3 w-3" /> {p.phone}
                            </a>
                          )}
                          {p.website && (
                            <a
                              href={p.website.startsWith("http") ? p.website : `https://${p.website}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                            >
                              <Globe className="h-3 w-3" /> Website
                            </a>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (expanded) {
                                setSelectedPlaceId(null);
                              } else {
                                setSelectedPlaceId(p.osm_id);
                                if (!route?.available) {
                                  loadRoutePreview(p.osm_id, p.latitude, p.longitude, travelMode);
                                }
                              }
                            }}
                            className="inline-flex items-center gap-1 text-xs font-medium text-navy-900 hover:text-teal-700"
                          >
                            {loadingRoute ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />
                            ) : (
                              <Navigation className="h-3.5 w-3.5" />
                            )}
                            {expanded ? "Hide route map" : route?.available ? "Show route map" : `Road ETA & map (${travelMode})`}
                          </button>
                          <div className="flex items-center gap-3 text-xs">
                            <a
                              href={osmDirUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-slate-600 hover:text-navy-900"
                            >
                              External directions <ExternalLink className="h-3 w-3" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleClaimVenue(p)}
                              className="font-medium text-teal-700 hover:underline"
                            >
                              Claim Venue
                            </button>
                          </div>
                        </div>
                      </article>

                      {/* Responsive full-width route preview directly below the selected card row */}
                      {showPreviewAfter && previewPlace && (
                        <div className="md:col-span-2 rounded-xl border border-teal-200 bg-white p-4 space-y-3 shadow-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-navy-900 truncate">
                                Route to {previewPlace.name}
                              </p>
                              <p className="text-xs text-slate-500">
                                {previewLoading
                                  ? `Calculating ${travelMode} route via OSRM…`
                                  : previewRoute?.available && previewRoute.distance_m != null
                                  ? `${formatDistance(previewRoute.distance_m)} road · ${formatDuration(
                                      (previewRoute.duration_s || 0) / 60
                                    )} (${previewRoute.profile}, no live traffic) · Straight-line: ${formatDistance(
                                      previewPlace.straight_line_distance_m
                                    )}`
                                  : `Straight-line distance: ${formatDistance(previewPlace.straight_line_distance_m)}`}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <div className="inline-flex items-center gap-1 text-xs">
                                {(["driving", "walking", "cycling"] as const).map((m) => (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => setTravelMode(m)}
                                    className={`rounded-md border px-2 py-1 capitalize font-medium ${
                                      travelMode === m
                                        ? "border-navy-900 bg-navy-900 text-white"
                                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                                    }`}
                                  >
                                    {m}
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setSelectedPlaceId(null)}
                                aria-label="Close route preview"
                                className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          </div>

                          {previewLoading && !previewRoute?.available ? (
                            <div className="flex h-56 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-600">
                              <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                              Loading {travelMode} road route from OpenStreetMap OSRM…
                            </div>
                          ) : previewRoute && !previewRoute.available ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-900">
                              <span>
                                {previewRoute.reason === "profile_not_supported"
                                  ? `Routing profile "${travelMode}" is unavailable for the configured provider.`
                                  : `Road routing unavailable (${previewRoute.reason}). Straight-line distance: ${formatDistance(
                                      previewRoute.straight_line_distance_m ?? previewPlace.straight_line_distance_m
                                    )}.`}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setRoutePreviews((prev) => {
                                    const copy = { ...prev };
                                    delete copy[previewCk];
                                    return copy;
                                  });
                                  loadRoutePreview(previewPlace.osm_id, previewPlace.latitude, previewPlace.longitude, travelMode);
                                }}
                                className="rounded bg-amber-900 px-2.5 py-1 text-white hover:bg-amber-800"
                              >
                                Retry route
                              </button>
                            </div>
                          ) : previewRoute?.available ? (
                            <Suspense fallback={<div className="h-64 rounded-lg bg-slate-100 animate-pulse" />}>
                              <RouteMap
                                destination={{ latitude: previewPlace.latitude, longitude: previewPlace.longitude }}
                                destinationLabel={previewPlace.name}
                                origin={{ lat: location.lat, lng: location.lng }}
                                geometry={previewRoute.geometry || null}
                                isSimulated={previewRoute.is_simulated}
                                onSelectOrigin={() => {}}
                              />
                            </Suspense>
                          ) : null}
                        </div>
                      )}
                    </Fragment>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
