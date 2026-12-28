import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import { Check, ChevronDown, Loader2, LocateFixed, MapPin, RefreshCw, Search, Trash2, X } from "lucide-react";
import { api } from "../services/api";
import { useLocationStore, type LocationSource } from "../stores/location";

const SOURCE_BADGE: Record<LocationSource, { text: string; cls: string }> = {
  detected: { text: "Detected", cls: "bg-teal-50 text-teal-800 border-teal-200" },
  manual: { text: "Manual", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  saved: { text: "Saved", cls: "bg-blue-50 text-blue-800 border-blue-200" },
};

const GEO_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: 20_000,
};

interface DraftLocation {
  lat: number;
  lng: number;
  label: string;
  city: string | null;
  accuracyM: number | null;
  source: "detected" | "manual";
}

export function LocationPill() {
  const { location, setPickerOpen } = useLocationStore();
  return (
    <button
      type="button"
      onClick={() => setPickerOpen(true)}
      aria-label="Change location"
      className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-navy-900 hover:border-teal-500 hover:bg-white transition-colors max-w-[165px] sm:max-w-[270px]"
    >
      <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-700" />
      <span className="truncate">{location ? location.label : "Set location"}</span>
      {location && (
        <span
          className={`hidden md:inline rounded border px-1.5 py-0.2 text-[10px] font-medium shrink-0 ${
            SOURCE_BADGE[location.source].cls
          }`}
        >
          {SOURCE_BADGE[location.source].text}
        </span>
      )}
      {location?.source === "detected" && location.accuracyM != null && (
        <span className="hidden lg:inline text-[10px] text-slate-500 shrink-0">±{Math.round(location.accuracyM)}m</span>
      )}
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
    </button>
  );
}

export function LocationPickerModal() {
  const { location, pickerOpen, confirmLocation, clearLocation, setPickerOpen } = useLocationStore();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [revLoading, setRevLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remember, setRemember] = useState(location?.source === "saved");

  const [draft, setDraft] = useState<DraftLocation | null>(null);

  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);

  // Sync draft with current confirmed location when modal opens
  useEffect(() => {
    if (!pickerOpen) return;
    setError(null);
    setResults([]);
    setRemember(location?.source === "saved");
    if (location) {
      setDraft({
        lat: location.lat,
        lng: location.lng,
        label: location.label,
        city: location.city ?? null,
        accuracyM: location.accuracyM ?? null,
        source: location.source === "detected" ? "detected" : "manual",
      });
    } else {
      setDraft(null);
    }
  }, [pickerOpen, location]);

  const reverseResolve = useCallback(async (lat: number, lng: number, fresh = true) => {
    setRevLoading(true);
    try {
      const rev = await api<any>(`/places/reverse?lat=${lat}&lng=${lng}&fresh=${fresh ? "true" : "false"}`);
      if (rev?.available && rev.label) {
        return { label: rev.label as string, city: (rev.city as string) || null };
      }
    } catch {
      // keep coordinate fallback
    } finally {
      setRevLoading(false);
    }
    return { label: `${lat.toFixed(4)}, ${lng.toFixed(4)}`, city: null };
  }, []);

  const updateDraftPin = useCallback(
    async (lat: number, lng: number, source: "detected" | "manual", accuracyM: number | null) => {
      const roundedLat = Number(lat.toFixed(6));
      const roundedLng = Number(lng.toFixed(6));
      setDraft({
        lat: roundedLat,
        lng: roundedLng,
        label: `${roundedLat.toFixed(4)}, ${roundedLng.toFixed(4)}`,
        city: null,
        accuracyM,
        source,
      });
      const resolved = await reverseResolve(roundedLat, roundedLng, true);
      setDraft((prev) =>
        prev && prev.lat === roundedLat && prev.lng === roundedLng
          ? { ...prev, label: resolved.label, city: resolved.city }
          : prev
      );
    },
    [reverseResolve]
  );

  // Interactive map with draggable marker and accuracy circle
  useEffect(() => {
    if (!pickerOpen || !draft || !mapElRef.current) return;

    if (!mapRef.current) {
      const map = L.map(mapElRef.current, { center: [draft.lat, draft.lng], zoom: 15 });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 19,
      }).addTo(map);

      const pinIcon = L.divIcon
        ? L.divIcon({
            className: "queueless-map-pin",
            html: `<svg width="28" height="36" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M14 0C6.268 0 0 6.268 0 14c0 9.625 14 22 14 22s14-12.375 14-22C28 6.268 21.732 0 14 0z" fill="#0D9488"/><circle cx="14" cy="13" r="5" fill="#FFFFFF"/></svg>`,
            iconSize: [28, 36],
            iconAnchor: [14, 36],
          })
        : undefined;
      const marker = L.marker([draft.lat, draft.lng], {
        draggable: true,
        ...(pinIcon ? { icon: pinIcon } : {}),
      }).addTo(map);
      marker.on("dragend", () => {
        const pos = marker.getLatLng();
        updateDraftPin(pos.lat, pos.lng, "manual", null);
      });

      map.on("click", (e: L.LeafletMouseEvent) => {
        updateDraftPin(e.latlng.lat, e.latlng.lng, "manual", null);
      });

      mapRef.current = map;
      markerRef.current = marker;
    }

    const map = mapRef.current;
    const marker = markerRef.current;
    if (marker) {
      marker.setLatLng([draft.lat, draft.lng]);
    }

    if (circleRef.current) {
      circleRef.current.remove();
      circleRef.current = null;
    }
    if (draft.accuracyM != null && draft.accuracyM > 0) {
      circleRef.current = L.circle([draft.lat, draft.lng], {
        radius: draft.accuracyM,
        color: "#0D9488",
        fillColor: "#14B8A6",
        fillOpacity: 0.14,
        weight: 1.5,
      }).addTo(map);
      map.fitBounds(circleRef.current.getBounds(), { padding: [24, 24], maxZoom: 16 });
    } else {
      map.setView([draft.lat, draft.lng], Math.max(map.getZoom(), 15));
    }
  }, [pickerOpen, draft?.lat, draft?.lng, draft?.accuracyM, updateDraftPin, draft]);

  // Clean up map when modal closes or draft cleared
  useEffect(() => {
    if ((!pickerOpen || !draft) && mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    }
  }, [pickerOpen, draft]);

  if (!pickerOpen) return null;

  const detectFreshGps = () => {
    setError(null);
    if (!navigator.geolocation) {
      setError("Geolocation is not supported in this browser. Search for your address below.");
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setGpsLoading(false);
        const accuracyM = pos.coords.accuracy ? Math.round(pos.coords.accuracy) : null;
        await updateDraftPin(pos.coords.latitude, pos.coords.longitude, "detected", accuracyM);
      },
      (err) => {
        setGpsLoading(false);
        if (err.code === err.PERMISSION_DENIED) {
          setError("Location permission denied. Search for your address or landmark below.");
        } else if (err.code === err.TIMEOUT) {
          setError("Location request timed out (20s). Try refreshing or search your address manually.");
        } else {
          setError("Browser could not determine your location. Search your address manually below.");
        }
      },
      GEO_OPTIONS
    );
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setError(null);
    setSearching(true);
    try {
      const res = await api<{ available: boolean; items: any[] }>(
        `/places/geocode?q=${encodeURIComponent(query.trim())}`
      );
      if (!res.available) {
        setError("Address search is temporarily unavailable. Try again in a moment.");
      } else {
        setResults(res.items || []);
        if (!res.items?.length) setError("No matching places found.");
      }
    } catch {
      setError("Could not search locations right now.");
    } finally {
      setSearching(false);
    }
  };

  const handleConfirm = () => {
    if (!draft) return;
    confirmLocation(
      {
        lat: draft.lat,
        lng: draft.lng,
        label: draft.label,
        city: draft.city,
        accuracyM: draft.accuracyM,
        source: draft.source,
      },
      remember
    );
    setPickerOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="loc-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id="loc-modal-title" className="text-base font-semibold text-navy-900">
              Set &amp; confirm your location
            </h2>
            <p className="text-xs text-slate-500">
              Detect a fresh GPS fix, search an address, or drag the pin to your exact spot.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPickerOpen(false)}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-navy-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Fresh high-accuracy GPS button */}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={gpsLoading}
            onClick={detectFreshGps}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-600 disabled:opacity-50"
          >
            {gpsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : draft ? <RefreshCw className="h-4 w-4" /> : <LocateFixed className="h-4 w-4" />}
            {gpsLoading ? "Getting fresh high-accuracy fix…" : draft ? "Refresh GPS location" : "Detect my current location"}
          </button>
          {location && (
            <button
              type="button"
              onClick={() => {
                clearLocation();
                setDraft(null);
              }}
              aria-label="Clear saved location"
              title="Clear saved location"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 px-3 text-slate-500 hover:bg-slate-50 hover:text-red-600"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>

        {error && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {error}
          </p>
        )}

        {/* Manual address search */}
        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search street, locality, or city (e.g. Kamla Nagar Agra)…"
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="rounded-lg bg-navy-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
          >
            {searching ? "…" : "Search"}
          </button>
        </form>

        {results.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 max-h-40 overflow-y-auto">
            {results.map((r, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => {
                    setDraft({
                      lat: r.latitude,
                      lng: r.longitude,
                      label: r.city && r.label !== r.city ? `${r.label}, ${r.city}` : r.label,
                      city: r.city || null,
                      accuracyM: null,
                      source: "manual",
                    });
                    setResults([]);
                  }}
                  className="w-full px-3.5 py-2 text-left hover:bg-slate-50"
                >
                  <p className="text-sm font-medium text-navy-900">{r.label}</p>
                  <p className="text-xs text-slate-500 truncate">{r.display_name}</p>
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Draggable pin + accuracy circle preview map */}
        {draft && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${SOURCE_BADGE[draft.source].cls}`}
                  >
                    {SOURCE_BADGE[draft.source].text}
                  </span>
                  {draft.accuracyM != null && (
                    <span className="text-[11px] text-slate-600">Accuracy ±{draft.accuracyM} m</span>
                  )}
                  {revLoading && <Loader2 className="h-3 w-3 animate-spin text-teal-700" />}
                </div>
                <p className="mt-1 text-sm font-semibold text-navy-900">{draft.label}</p>
                <p className="text-[11px] font-mono text-slate-500">
                  {draft.lat.toFixed(5)}, {draft.lng.toFixed(5)}
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <div ref={mapElRef} className="h-52 w-full rounded-lg border border-slate-200 bg-slate-100" />
              <p className="text-[11px] text-slate-500">
                Drag the pin or click the map to fine-tune your exact spot.
                {draft.accuracyM != null && draft.accuracyM >= 150
                  ? " The shaded circle shows your browser's reported accuracy radius."
                  : ""}
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
              />
              <span>Remember this confirmed location on this device (saved locally only)</span>
            </label>

            <button
              type="button"
              onClick={handleConfirm}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-navy-800"
            >
              <Check className="h-4 w-4" /> Confirm Location
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
