import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { ChevronDown, Loader2, LocateFixed, MapPin, Search, X } from "lucide-react";
import { api } from "../services/api";
import { LOCATION_PRESETS, useLocationStore } from "../stores/location";

export function LocationPill() {
  const { location, setPickerOpen } = useLocationStore();
  return (
    <button
      type="button"
      onClick={() => setPickerOpen(true)}
      aria-label="Change location"
      className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-navy-900 hover:border-teal-500 hover:bg-white transition-colors max-w-[155px] sm:max-w-[240px]"
    >
      <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-700" />
      <span className="truncate">{location.label}</span>
      {location.source === "gps" && location.accuracyM != null && (
        <span className="hidden lg:inline text-[10px] text-slate-500 shrink-0">
          ±{Math.round(location.accuracyM)}m
        </span>
      )}
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
    </button>
  );
}

export function LocationPickerModal() {
  const { location, pickerOpen, setLocation, setPickerOpen } = useLocationStore();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPinMap, setShowPinMap] = useState(false);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!pickerOpen || !showPinMap || !mapElRef.current) return;
    if (mapRef.current) return;
    const map = L.map(mapElRef.current, { center: [location.lat, location.lng], zoom: 13 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);
    const marker = L.marker([location.lat, location.lng]).addTo(map);
    map.on("click", async (e: L.LeafletMouseEvent) => {
      const lat = Number(e.latlng.lat.toFixed(5));
      const lng = Number(e.latlng.lng.toFixed(5));
      marker.setLatLng([lat, lng]);
      let label = `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
      let city: string | null = null;
      try {
        const rev = await api<any>(`/places/reverse?lat=${lat}&lng=${lng}`);
        if (rev?.available && rev.label) {
          label = rev.label;
          city = rev.city || null;
        }
      } catch {
        // keep coordinate fallback label
      }
      setLocation({ lat, lng, label, city, accuracyM: null, source: "manual" });
      setPickerOpen(false);
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [pickerOpen, showPinMap, location.lat, location.lng, setLocation, setPickerOpen]);

  if (!pickerOpen) return null;

  const detectGps = () => {
    setError(null);
    if (!navigator.geolocation) {
      setError("Geolocation is not supported in this browser. Choose a city or pick a pin on the map.");
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(5));
        const lng = Number(pos.coords.longitude.toFixed(5));
        const accuracyM = pos.coords.accuracy ? Math.round(pos.coords.accuracy) : null;
        let label = `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
        let city: string | null = null;
        try {
          const rev = await api<any>(`/places/reverse?lat=${lat}&lng=${lng}`);
          if (rev?.available && rev.label) {
            label = rev.label;
            city = rev.city || null;
          }
        } catch {
          // keep coordinate label if Nominatim unavailable
        }
        setLocation({ lat, lng, label, city, accuracyM, source: "gps" });
        setGpsLoading(false);
        setPickerOpen(false);
      },
      (err) => {
        setGpsLoading(false);
        setError(
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied. Search for a city or drop a pin on the map below."
            : "Could not determine GPS position. Please select a location manually."
        );
      },
      { enableHighAccuracy: true, timeout: 10_000 }
    );
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setError(null);
    setSearching(true);
    try {
      const res = await api<{ available: boolean; items: any[] }>(`/places/geocode?q=${encodeURIComponent(query.trim())}`);
      if (!res.available) {
        setError("Location search is temporarily unavailable. Use a quick city or map pin.");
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="loc-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 id="loc-modal-title" className="text-base font-semibold text-navy-900">Choose your location</h2>
            <p className="text-xs text-slate-500">
              Used only in this session to find nearby establishments and road routes. No location history is stored.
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

        <button
          type="button"
          disabled={gpsLoading}
          onClick={detectGps}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-600 disabled:opacity-50"
        >
          {gpsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
          {gpsLoading ? "Detecting location…" : "Use my current GPS location"}
        </button>

        {error && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {error}
          </p>
        )}

        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search city or locality (e.g. Sanjay Place Agra, Mathura)…"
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
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 max-h-44 overflow-y-auto">
            {results.map((r, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => {
                    setLocation({
                      lat: r.latitude,
                      lng: r.longitude,
                      label: r.city && r.label !== r.city ? `${r.label}, ${r.city}` : r.label,
                      city: r.city,
                      accuracyM: null,
                      source: "manual",
                    });
                    setPickerOpen(false);
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50"
                >
                  <p className="text-sm font-medium text-navy-900">{r.label}</p>
                  <p className="text-xs text-slate-500 truncate">{r.display_name}</p>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2">
          <p className="text-xs font-medium text-slate-500">Quick locations</p>
          <div className="flex flex-wrap gap-2">
            {LOCATION_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setLocation(p);
                  setPickerOpen(false);
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  location.label === p.label
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-slate-100 pt-3 space-y-2">
          <button
            type="button"
            onClick={() => setShowPinMap((v) => !v)}
            className="text-xs font-medium text-teal-700 hover:underline"
          >
            {showPinMap ? "Hide map pin picker" : "Or pick a pin directly on the map"}
          </button>
          {showPinMap && (
            <div className="space-y-1">
              <p className="text-[11px] text-slate-500">Click anywhere on the map to set your location.</p>
              <div ref={mapElRef} className="h-52 w-full rounded-lg border border-slate-200" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
