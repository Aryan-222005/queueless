import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import L from "leaflet";
import { CheckCircle2, Clock, MapPin, ShieldCheck } from "lucide-react";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";
import type { DiscoveryPlace } from "../types/api";

const CLAIM_DRAFT_KEY = "queueless_pending_claim_place";

function loadPlaceFromStateOrSession(statePlace?: DiscoveryPlace): DiscoveryPlace | null {
  if (statePlace) {
    try {
      window.sessionStorage.setItem(CLAIM_DRAFT_KEY, JSON.stringify(statePlace));
    } catch {
      // ignore
    }
    return statePlace;
  }
  try {
    const raw = window.sessionStorage.getItem(CLAIM_DRAFT_KEY);
    return raw ? (JSON.parse(raw) as DiscoveryPlace) : null;
  } catch {
    return null;
  }
}

export function ClaimVenuePage() {
  const routerLocation = useLocation();
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);

  const statePlace = (routerLocation.state as { place?: DiscoveryPlace } | null)?.place;
  const [place] = useState<DiscoveryPlace | null>(() => loadPlaceFromStateOrSession(statePlace));

  // Strictly populated from the selected establishment's metadata — NEVER customer coordinates.
  const [form, setForm] = useState(() => ({
    organization_name: place?.name || "",
    category: place?.type || "OTHER",
    subcategory: place?.subcategory || "",
    physical_address: place?.address || "",
    city: place?.city || place?.locality || "",
    state: place?.state || "",
    postal_code: place?.postal_code || "",
    latitude: place ? place.latitude : 0,
    longitude: place ? place.longitude : 0,
    phone: place?.phone || "",
    website: place?.website || "",
    representative_name: user?.full_name || "",
    designation: "",
    official_email: user?.email || "",
    contact_phone: user?.phone || "",
    authorization_declared: false,
  }));

  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);

  // Draggable map pin initialized strictly to the ESTABLISHMENT's actual coordinates
  useEffect(() => {
    if (!place || !mapElRef.current || mapRef.current) return;
    const map = L.map(mapElRef.current, { center: [place.latitude, place.longitude], zoom: 16 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);
    const marker = L.marker([place.latitude, place.longitude], { draggable: true }).addTo(map);
    marker.on("dragend", () => {
      const p = marker.getLatLng();
      setForm((prev) => ({ ...prev, latitude: Number(p.lat.toFixed(6)), longitude: Number(p.lng.toFixed(6)) }));
    });
    map.on("click", (e: L.LeafletMouseEvent) => {
      marker.setLatLng(e.latlng);
      setForm((prev) => ({
        ...prev,
        latitude: Number(e.latlng.lat.toFixed(6)),
        longitude: Number(e.latlng.lng.toFixed(6)),
      }));
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [place]);

  const { data: myClaims } = useQuery({
    queryKey: ["my-venue-claims"],
    queryFn: () => api<{ items: any[] }>("/claims/mine"),
  });

  const submit = useMutation({
    mutationFn: () => {
      if (!place) throw new Error("No establishment selected.");
      return api("/claims", {
        method: "POST",
        body: {
          osm_element_type: place.osm_element_type,
          osm_id: place.osm_id,
          source: place.source,
          organization_name: form.organization_name,
          category: form.category,
          subcategory: form.subcategory || null,
          physical_address: form.physical_address || null,
          city: form.city || null,
          state: form.state || null,
          postal_code: form.postal_code || null,
          latitude: form.latitude,
          longitude: form.longitude,
          phone: form.phone || null,
          website: form.website || null,
          representative_name: form.representative_name,
          designation: form.designation,
          official_email: form.official_email,
          contact_phone: form.contact_phone,
          authorization_declared: form.authorization_declared,
        },
      });
    },
    onSuccess: (res: any) => {
      setErr(null);
      setSuccess(res.message);
      try {
        window.sessionStorage.removeItem(CLAIM_DRAFT_KEY);
      } catch {
        // ignore
      }
      qc.invalidateQueries({ queryKey: ["my-venue-claims"] });
    },
    onError: (e) => {
      setSuccess(null);
      setErr(e instanceof ApiError ? e.message : "Could not submit claim.");
    },
  });

  if (!place) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 space-y-4">
        <h1 className="text-xl font-bold text-navy-900">Claim an establishment</h1>
        <p className="text-sm text-slate-600">
          Select a real OpenStreetMap establishment from the{" "}
          <Link to="/app" className="font-medium text-teal-700 hover:underline">
            discovery screen
          </Link>{" "}
          and click <strong>Claim Venue</strong> to prefill its details, or{" "}
          <Link to="/register-org" className="font-medium text-teal-700 hover:underline">
            register a new organization
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 space-y-6">
      <div>
        <Link to="/app" className="text-xs font-medium text-teal-700 hover:underline">
          ← Back to discovery
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold text-navy-900">Claim venue: {place.name}</h1>
          <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-mono text-slate-600">
            OSM {place.osm_id}
          </span>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Verify the prefilled OpenStreetMap details below and submit your representative credentials. Claims remain{" "}
          <strong>Pending Verification</strong> until approved by a QueueLess administrator.
        </p>
      </div>

      {/* OSM source metadata summary (explicitly flags missing tags — never fabricated) */}
      <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 grid gap-2 sm:grid-cols-2">
        <div>
          <span className="text-slate-500">Source:</span>{" "}
          <strong className="capitalize">{place.source}</strong> ({place.osm_element_type} #{place.osm_raw_id})
        </div>
        <div>
          <span className="text-slate-500">Detected category:</span>{" "}
          <strong>
            {place.type}
            {place.subcategory ? ` · ${place.subcategory}` : ""}
          </strong>
        </div>
        <div>
          <span className="text-slate-500">OSM phone:</span>{" "}
          <strong>{place.phone || "Unavailable in OpenStreetMap"}</strong>
        </div>
        <div>
          <span className="text-slate-500">OSM website:</span>{" "}
          <strong>{place.website || "Unavailable in OpenStreetMap"}</strong>
        </div>
      </section>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 shadow-sm"
      >
        {err && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {err}
          </div>
        )}
        {success && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <div className="space-y-4">
          <h2 className="text-sm font-semibold text-navy-900">1. Establishment details (prefilled from OpenStreetMap)</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="claim-name" className="block text-xs font-medium text-slate-700">
                Organization name *
              </label>
              <input
                id="claim-name"
                required
                value={form.organization_name}
                onChange={(e) => setForm({ ...form, organization_name: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="claim-cat" className="block text-xs font-medium text-slate-700">
                  Category *
                </label>
                <select
                  id="claim-cat"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                >
                  <option value="HEALTHCARE">Healthcare</option>
                  <option value="BANK">Banks</option>
                  <option value="EDUCATION">Education</option>
                  <option value="GOVERNMENT">Government</option>
                  <option value="OFFICE">Offices</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
              <div>
                <label htmlFor="claim-subcat" className="block text-xs font-medium text-slate-700">
                  Subcategory
                </label>
                <input
                  id="claim-subcat"
                  value={form.subcategory}
                  placeholder="Unavailable in OSM"
                  onChange={(e) => setForm({ ...form, subcategory: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="claim-addr" className="block text-xs font-medium text-slate-700">
              Physical address
            </label>
            <input
              id="claim-addr"
              value={form.physical_address}
              placeholder="Unavailable in OpenStreetMap — enter full street address"
              onChange={(e) => setForm({ ...form, physical_address: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="claim-city" className="block text-xs font-medium text-slate-700">City</label>
              <input
                id="claim-city"
                value={form.city}
                placeholder="Unavailable in OSM"
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-state" className="block text-xs font-medium text-slate-700">State</label>
              <input
                id="claim-state"
                value={form.state}
                placeholder="Unavailable in OSM"
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-pin" className="block text-xs font-medium text-slate-700">Postal code</label>
              <input
                id="claim-pin"
                value={form.postal_code}
                placeholder="Unavailable in OSM"
                onChange={(e) => setForm({ ...form, postal_code: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="claim-phone" className="block text-xs font-medium text-slate-700">Establishment phone</label>
              <input
                id="claim-phone"
                value={form.phone}
                placeholder="Unavailable in OSM"
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-web" className="block text-xs font-medium text-slate-700">Website</label>
              <input
                id="claim-web"
                value={form.website}
                placeholder="Unavailable in OSM"
                onChange={(e) => setForm({ ...form, website: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Establishment pin confirmation */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                <MapPin className="h-3.5 w-3.5 text-teal-700" /> Confirm establishment pin (drag to adjust if needed)
              </span>
              <span className="font-mono text-slate-500">
                {form.latitude.toFixed(6)}, {form.longitude.toFixed(6)}
              </span>
            </div>
            <div ref={mapElRef} className="h-52 w-full rounded-lg border border-slate-200 bg-slate-100" />
          </div>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-4">
          <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-teal-700" /> 2. Authorized representative details
          </h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="rep-name" className="block text-xs font-medium text-slate-700">Representative full name *</label>
              <input
                id="rep-name"
                required
                value={form.representative_name}
                onChange={(e) => setForm({ ...form, representative_name: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="rep-role" className="block text-xs font-medium text-slate-700">Designation / Role *</label>
              <input
                id="rep-role"
                required
                placeholder="e.g. Clinic Administrator, Branch Manager"
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="rep-email" className="block text-xs font-medium text-slate-700">Official email *</label>
              <input
                id="rep-email"
                type="email"
                required
                value={form.official_email}
                onChange={(e) => setForm({ ...form, official_email: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="rep-phone" className="block text-xs font-medium text-slate-700">Representative contact phone *</label>
              <input
                id="rep-phone"
                required
                minLength={6}
                placeholder="+91-..."
                value={form.contact_phone}
                onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            <input
              type="checkbox"
              required
              checked={form.authorization_declared}
              onChange={(e) => setForm({ ...form, authorization_declared: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700"
            />
            <span>
              I declare that I am an authorized representative of <strong>{form.organization_name}</strong> and understand
              that this venue will remain pending until verified by a QueueLess administrator.
            </span>
          </label>
        </div>

        <button
          type="submit"
          disabled={submit.isPending || !form.authorization_declared}
          className="rounded-lg bg-navy-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
        >
          {submit.isPending ? "Submitting claim…" : "Submit Venue Claim"}
        </button>
      </form>

      {(myClaims?.items.length ?? 0) > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-navy-900">Your submitted venue claims</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {myClaims!.items.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className="font-medium text-navy-900">
                    {c.organization_name} <span className="text-xs font-mono text-slate-400">({c.osm_id})</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    {c.category}
                    {c.subcategory ? ` · ${c.subcategory}` : ""} · {c.latitude.toFixed(4)}, {c.longitude.toFixed(4)}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  <Clock className="h-3 w-3" /> {c.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
