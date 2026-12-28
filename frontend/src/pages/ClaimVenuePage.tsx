import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import L from "leaflet";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileUp,
  Loader2,
  MapPin,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";
import type { DiscoveryPlace } from "../types/api";

const CLAIM_DRAFT_KEY = "queueless_pending_claim_place";

const SUBCATEGORIES_BY_CATEGORY: Record<string, string[]> = {
  HEALTHCARE: ["Hospitals", "Clinics", "Diagnostic centres", "Dental clinics", "Eye care centres", "Pharmacies"],
  BANK: ["Public sector banks", "Private sector banks", "Cooperative banks", "Financial service branches"],
  GOVERNMENT: ["RTO offices", "Aadhaar service centres", "Passport service centres", "Municipal offices", "Tehsil offices", "Citizen service centres"],
  UTILITIES: ["Electricity customer service centres", "Water supply customer service centres", "Gas distribution customer service centres"],
  EDUCATION: ["Universities", "Colleges", "Admission centres", "Educational administrative offices"],
  SERVICE_CENTRE: ["Telecom service centres", "Mobile repair centres", "Electronics service centres", "Automobile service centres", "Authorized product repair centres"],
  OFFICE: ["Service centres", "Customer support desks"],
  OTHER: ["Service centre", "Other"],
};

const DESIGNATIONS_BY_CATEGORY: Record<string, string[]> = {
  HEALTHCARE: ["Hospital Administrator", "Medical Superintendent", "Doctor / Owner", "Clinic Manager", "Laboratory Manager", "Authorized Representative", "Other"],
  BANK: ["Branch Manager", "Assistant Branch Manager", "Operations Manager", "Authorized Representative", "Other"],
  GOVERNMENT: ["Department Head", "Administrative Officer", "Authorized Officer", "Other"],
  UTILITIES: ["Centre Manager", "Customer Service Officer", "Operations Head", "Authorized Representative", "Other"],
  EDUCATION: ["Principal", "Registrar", "Administrative Officer", "Admissions Officer", "Authorized Representative", "Other"],
  SERVICE_CENTRE: ["Service Centre Manager", "Store Manager", "Operations Head", "Authorized Representative", "Other"],
  OFFICE: ["Office Manager", "Operations Head", "Authorized Representative", "Other"],
  OTHER: ["Authorized Representative", "Manager", "Owner", "Other"],
};

function normalizeCity(raw?: string | null): string {
  if (!raw) return "";
  return raw
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ""))
    .join(" ");
}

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
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [showAdvancedCoords, setShowAdvancedCoords] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [docType, setDocType] = useState("REGISTRATION_CERT");
  const [submittedClaim, setSubmittedClaim] = useState<any | null>(null);
  const [customDesignation, setCustomDesignation] = useState("");
  const editedFieldsRef = useRef<Set<string>>(new Set());

  const [form, setForm] = useState(() => ({
    organization_name: place?.official_name || place?.name || "",
    category: place?.type || "OTHER",
    subcategory: place?.subcategory || "",
    physical_address: place?.address || "",
    city: normalizeCity(place?.city || place?.locality || ""),
    district: place?.district || "",
    state: place?.state || "",
    postal_code: place?.postal_code || "",
    country: place?.country || "India",
    latitude: place ? place.latitude : 0,
    longitude: place ? place.longitude : 0,
    phone: place?.phone || "",
    website: place?.website || "",
    establishment_email: place?.email || "",
    registration_number: "",
    representative_name: user?.full_name || "",
    designation: "",
    official_email: "",
    contact_phone: user?.phone || "",
    supporting_evidence: "",
    authorization_declared: false,
  }));

  const [err, setErr] = useState<string | null>(null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);

  const updateField = (key: keyof typeof form, value: any) => {
    editedFieldsRef.current.add(key);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  // Automatic background enrichment using ESTABLISHMENT's own coordinates (never overwrites user edits)
  useEffect(() => {
    if (!place) return;
    let cancelled = false;
    setEnriching(true);
    api<{ fields: Record<string, string | null> }>("/places/enrich", {
      method: "POST",
      body: {
        name: place.name,
        osm_id: place.osm_id,
        latitude: place.latitude,
        longitude: place.longitude,
        osm_tags: {
          ...(place.official_name ? { official_name: place.official_name } : {}),
          ...(place.wikidata ? { wikidata: place.wikidata } : {}),
          ...(place.phone ? { phone: place.phone } : {}),
          ...(place.website ? { website: place.website } : {}),
          ...(place.email ? { email: place.email } : {}),
        },
      },
    })
      .then((res) => {
        if (cancelled || !res?.fields) return;
        const f = res.fields;
        setForm((prev) => {
          const next = { ...prev };
          const map: Array<[keyof typeof form, string | null | undefined]> = [
            ["physical_address", f.address],
            ["city", f.city ? normalizeCity(f.city) : null],
            ["district", f.district],
            ["state", f.state],
            ["postal_code", f.postal_code],
            ["country", f.country],
            ["phone", f.phone],
            ["website", f.website],
            ["establishment_email", f.email],
          ];
          for (const [k, v] of map) {
            if (!editedFieldsRef.current.has(k) && !prev[k] && v) {
              (next as any)[k] = v;
            }
          }
          return next;
        });
      })
      .catch(() => {
        // graceful non-blocking fallback
      })
      .finally(() => {
        if (!cancelled) setEnriching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [place]);

  // Draggable map pin initialized strictly to the ESTABLISHMENT's actual coordinates using custom SVG DivIcon
  useEffect(() => {
    if (step !== 1 || !place || !mapElRef.current || mapRef.current) return;
    const map = L.map(mapElRef.current, { center: [form.latitude || place.latitude, form.longitude || place.longitude], zoom: 16 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);
    const pinIcon = L.divIcon
      ? L.divIcon({
          className: "queueless-claim-pin",
          html: `<svg width="28" height="36" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M14 0C6.268 0 0 6.268 0 14c0 9.625 14 22 14 22s14-12.375 14-22C28 6.268 21.732 0 14 0z" fill="#0F172A"/><circle cx="14" cy="13" r="5" fill="#14B8A6"/></svg>`,
          iconSize: [28, 36],
          iconAnchor: [14, 36],
        })
      : undefined;
    const marker = L.marker([form.latitude || place.latitude, form.longitude || place.longitude], {
      draggable: true,
      ...(pinIcon ? { icon: pinIcon } : {}),
    }).addTo(map);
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
    markerRef.current = marker;
    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, place]);

  const { data: myClaims } = useQuery({
    queryKey: ["my-venue-claims"],
    queryFn: () => api<{ items: any[] }>("/claims/mine"),
  });

  const finalDesignation = form.designation === "Other" ? customDesignation.trim() : form.designation.trim();

  const submit = useMutation({
    mutationFn: async () => {
      if (!place) throw new Error("No establishment selected.");
      if (form.physical_address.trim().length < 8) {
        throw new ApiError(400, "invalid_address", "Please enter a complete street address (at least 8 characters).");
      }
      if (!finalDesignation || finalDesignation.length < 2) {
        throw new ApiError(400, "invalid_designation", "Please select or enter your role/designation.");
      }
      const created: any = await api("/claims", {
        method: "POST",
        body: {
          osm_element_type: place.osm_element_type,
          osm_id: place.osm_id,
          source: place.source,
          organization_name: form.organization_name.trim(),
          category: form.category,
          subcategory: form.subcategory || null,
          physical_address: form.physical_address.trim(),
          city: normalizeCity(form.city) || null,
          district: form.district.trim() || null,
          state: form.state.trim() || null,
          postal_code: form.postal_code.trim() || null,
          country: form.country.trim() || "India",
          latitude: form.latitude,
          longitude: form.longitude,
          phone: form.phone.trim() || null,
          website: form.website.trim() || null,
          establishment_email: form.establishment_email.trim() || null,
          registration_number: form.registration_number.trim() || null,
          representative_name: form.representative_name.trim(),
          designation: finalDesignation,
          official_email: form.official_email.trim(),
          contact_phone: form.contact_phone.trim(),
          supporting_evidence: form.supporting_evidence.trim() || null,
          authorization_declared: form.authorization_declared,
          original_osm_metadata: {
            name: place.name,
            type: place.type,
            subcategory: place.subcategory || null,
            address: place.address || null,
            city: place.city || place.locality || null,
            state: place.state || null,
            postal_code: place.postal_code || null,
            latitude: place.latitude,
            longitude: place.longitude,
            phone: place.phone || null,
            website: place.website || null,
          },
        },
      });

      // Upload optional supporting document privately if attached
      if (selectedFile && created?.id) {
        const fd = new FormData();
        fd.append("file", selectedFile);
        fd.append("doc_type", docType);
        const token = useAuthStore.getState().accessToken;
        const upRes = await fetch(`/api/v1/claims/${created.id}/documents`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          credentials: "include",
          body: fd,
        });
        if (!upRes.ok) {
          const errData = await upRes.json().catch(() => null);
          throw new ApiError(upRes.status, "upload_failed", errData?.error?.message || "Claim submitted, but document upload failed.");
        }
      }
      return created;
    },
    onSuccess: (res: any) => {
      setErr(null);
      setSubmittedClaim(res);
      try {
        window.sessionStorage.removeItem(CLAIM_DRAFT_KEY);
      } catch {
        // ignore
      }
      qc.invalidateQueries({ queryKey: ["my-venue-claims"] });
    },
    onError: (e) => {
      setErr(e instanceof ApiError ? e.message : "Could not submit claim.");
    },
  });

  if (!place && !submittedClaim) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 space-y-4">
        <h1 className="text-xl font-bold text-navy-900">Claim an establishment</h1>
        <p className="text-sm text-slate-600">
          Select an establishment from the{" "}
          <Link to="/app" className="font-medium text-teal-700 hover:underline">
            discovery screen
          </Link>{" "}
          and click <strong>Claim Venue</strong> to get started, or{" "}
          <Link to="/register-org" className="font-medium text-teal-700 hover:underline">
            register a new organization
          </Link>
          .
        </p>
      </div>
    );
  }

  if (submittedClaim) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10 space-y-6">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 space-y-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
            <div className="space-y-1">
              <h1 className="text-xl font-bold text-navy-900">Claim submitted for verification</h1>
              <p className="text-sm text-slate-700">
                Reference number:{" "}
                <strong className="font-mono text-navy-900">{submittedClaim.reference_number}</strong>
              </p>
            </div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-white p-4 text-sm text-slate-700 space-y-1">
            <p><strong>Establishment:</strong> {submittedClaim.organization_name}</p>
            <p><strong>Status:</strong> Pending Verification</p>
            <p className="text-xs text-slate-500 pt-1">
              Our platform team will manually review your details and supporting evidence before activating live queue bookings.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/app" className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800">
              Back to services
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const subcatOptions = SUBCATEGORIES_BY_CATEGORY[form.category] || SUBCATEGORIES_BY_CATEGORY.OTHER;
  const desigOptions = DESIGNATIONS_BY_CATEGORY[form.category] || DESIGNATIONS_BY_CATEGORY.OTHER;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 space-y-6">
      <div>
        <Link to="/app" className="text-xs font-medium text-teal-700 hover:underline">
          ← Back to discovery
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-navy-900">Claim venue: {form.organization_name || place?.name}</h1>
        <p className="mt-1 flex items-center gap-2 text-sm text-slate-600">
          We&apos;ve filled in the available establishment details. Please review them and complete any missing information.
          {enriching && <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700 shrink-0" />}
        </p>
      </div>

      {/* 3-Stage Stepper */}
      <ol className="grid grid-cols-3 gap-2 text-xs" aria-label="Onboarding steps">
        {[
          [1, "1. Establishment details"],
          [2, "2. Representative & proof"],
          [3, "3. Review & submit"],
        ].map(([num, label]) => (
          <li
            key={num}
            className={`rounded-lg border px-3 py-2 font-medium text-center ${
              step === num
                ? "border-navy-900 bg-navy-900 text-white"
                : step > (num as number)
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-white text-slate-500"
            }`}
          >
            {label}
          </li>
        ))}
      </ol>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 shadow-sm">
        {err && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {err}
          </div>
        )}

        {/* STAGE 1: ESTABLISHMENT DETAILS & MAP */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="claim-name" className="block text-xs font-medium text-slate-700">
                  Organization name *
                </label>
                <input
                  id="claim-name"
                  required
                  value={form.organization_name}
                  onChange={(e) => updateField("organization_name", e.target.value)}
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
                    onChange={(e) => {
                      const nextCat = e.target.value;
                      const opts = SUBCATEGORIES_BY_CATEGORY[nextCat] || [];
                      editedFieldsRef.current.add("category");
                      setForm((prev) => ({
                        ...prev,
                        category: nextCat,
                        subcategory: opts.includes(prev.subcategory) ? prev.subcategory : "",
                        designation: "",
                      }));
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    <option value="HEALTHCARE">Healthcare</option>
                    <option value="BANK">Banking</option>
                    <option value="GOVERNMENT">Government</option>
                    <option value="UTILITIES">Utilities</option>
                    <option value="EDUCATION">Education</option>
                    <option value="SERVICE_CENTRE">Service Centres</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="claim-subcat" className="block text-xs font-medium text-slate-700">
                    Subcategory
                  </label>
                  <select
                    id="claim-subcat"
                    value={form.subcategory}
                    onChange={(e) => updateField("subcategory", e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    <option value="">Select subcategory</option>
                    {subcatOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="claim-addr" className="block text-xs font-medium text-slate-700">
                Street address *
              </label>
              <input
                id="claim-addr"
                required
                minLength={8}
                value={form.physical_address}
                placeholder="Enter street address, building, or landmark"
                onChange={(e) => updateField("physical_address", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor="claim-city" className="block text-xs font-medium text-slate-700">City</label>
                <input
                  id="claim-city"
                  value={form.city}
                  placeholder="Enter city"
                  onChange={(e) => updateField("city", e.target.value)}
                  onBlur={(e) => setForm((prev) => ({ ...prev, city: normalizeCity(e.target.value) }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="claim-district" className="block text-xs font-medium text-slate-700">District</label>
                <input
                  id="claim-district"
                  value={form.district}
                  placeholder="Enter district"
                  onChange={(e) => updateField("district", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="claim-state" className="block text-xs font-medium text-slate-700">State</label>
                <input
                  id="claim-state"
                  value={form.state}
                  placeholder="Enter state"
                  onChange={(e) => updateField("state", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="claim-pin" className="block text-xs font-medium text-slate-700">PIN code</label>
                <input
                  id="claim-pin"
                  value={form.postal_code}
                  placeholder="Enter PIN code"
                  onChange={(e) => updateField("postal_code", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="claim-phone" className="block text-xs font-medium text-slate-700">Establishment phone</label>
                <input
                  id="claim-phone"
                  value={form.phone}
                  placeholder="Enter phone number"
                  onChange={(e) => updateField("phone", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="claim-web" className="block text-xs font-medium text-slate-700">Official website</label>
                <input
                  id="claim-web"
                  value={form.website}
                  placeholder="Enter website URL (optional)"
                  onChange={(e) => updateField("website", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="claim-est-email" className="block text-xs font-medium text-slate-700">Public email</label>
                <input
                  id="claim-est-email"
                  type="email"
                  value={form.establishment_email}
                  placeholder="Enter public email (optional)"
                  onChange={(e) => updateField("establishment_email", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                  <MapPin className="h-3.5 w-3.5 text-teal-700" /> Confirm entrance location (drag marker or click map)
                </span>
                <div className="flex items-center gap-3">
                  {place && (
                    <button
                      type="button"
                      onClick={() => {
                        setForm((prev) => ({ ...prev, latitude: place.latitude, longitude: place.longitude }));
                        markerRef.current?.setLatLng([place.latitude, place.longitude]);
                        mapRef.current?.setView([place.latitude, place.longitude], 16);
                      }}
                      className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                    >
                      <RotateCcw className="h-3 w-3" /> Reset pin
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowAdvancedCoords((v) => !v)}
                    className="text-slate-500 hover:text-navy-900"
                  >
                    {showAdvancedCoords ? "Hide advanced" : "Advanced"}
                  </button>
                </div>
              </div>
              <div ref={mapElRef} className="h-52 w-full rounded-lg border border-slate-200 bg-slate-100" />
              {showAdvancedCoords && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <label className="text-xs text-slate-600">
                    Latitude
                    <input
                      type="number"
                      step="any"
                      value={form.latitude}
                      onChange={(e) => updateField("latitude", Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </label>
                  <label className="text-xs text-slate-600">
                    Longitude
                    <input
                      type="number"
                      step="any"
                      value={form.longitude}
                      onChange={(e) => updateField("longitude", Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  if (form.organization_name.trim().length < 2) {
                    setErr("Please enter the organization name.");
                    return;
                  }
                  if (form.physical_address.trim().length < 8) {
                    setErr("Please enter a complete street address (at least 8 characters).");
                    return;
                  }
                  setErr(null);
                  setStep(2);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-navy-800"
              >
                Continue <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* STAGE 2: REPRESENTATIVE & VERIFICATION EVIDENCE */}
        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-teal-700" /> Authorized representative &amp; verification proof
            </h2>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="rep-name" className="block text-xs font-medium text-slate-700">Representative full name *</label>
                <input
                  id="rep-name"
                  required
                  value={form.representative_name}
                  onChange={(e) => updateField("representative_name", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="rep-role" className="block text-xs font-medium text-slate-700">Designation / Role *</label>
                <select
                  id="rep-role"
                  required
                  value={form.designation}
                  onChange={(e) => updateField("designation", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select designation…</option>
                  {desigOptions.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
                {form.designation === "Other" && (
                  <input
                    required
                    placeholder="Enter your designation"
                    value={customDesignation}
                    onChange={(e) => setCustomDesignation(e.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                )}
              </div>
              <div>
                <label htmlFor="rep-email" className="block text-xs font-medium text-slate-700">Official organization email *</label>
                <input
                  id="rep-email"
                  type="email"
                  required
                  placeholder="admin@your-organization.org"
                  value={form.official_email}
                  onChange={(e) => updateField("official_email", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                {form.establishment_email && form.official_email !== form.establishment_email && (
                  <button
                    type="button"
                    onClick={() => updateField("official_email", form.establishment_email)}
                    className="mt-1 text-[11px] text-teal-700 hover:underline"
                  >
                    Use listed public email ({form.establishment_email})
                  </button>
                )}
              </div>
              <div>
                <label htmlFor="rep-phone" className="block text-xs font-medium text-slate-700">Representative phone *</label>
                <input
                  id="rep-phone"
                  required
                  placeholder="+91-..."
                  value={form.contact_phone}
                  onChange={(e) => updateField("contact_phone", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-num" className="block text-xs font-medium text-slate-700">
                  Registration / licence number (optional)
                </label>
                <input
                  id="reg-num"
                  placeholder="e.g. Clinic / Establishment registration ID"
                  value={form.registration_number}
                  onChange={(e) => updateField("registration_number", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="doc-type" className="block text-xs font-medium text-slate-700">Document type</label>
                <select
                  id="doc-type"
                  value={docType}
                  onChange={(e) => setDocType(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="REGISTRATION_CERT">Registration Certificate</option>
                  <option value="LICENCE">Establishment Licence</option>
                  <option value="AUTHORIZATION_LETTER">Authorization Letter</option>
                  <option value="APPOINTMENT_PROOF">Proof of Appointment</option>
                  <option value="OTHER">Other Evidence</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Supporting verification document (PDF, JPG, or PNG — max 5 MB, stored privately)
              </label>
              <label className="mt-1 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs text-slate-600 hover:border-teal-500">
                <FileUp className="h-4 w-4 text-teal-700" />
                <span>{selectedFile ? `${selectedFile.name} (${Math.round(selectedFile.size / 1024)} KB)` : "Choose PDF, JPG, or PNG file"}</span>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
              </label>
              <p className="mt-1 text-[11px] text-slate-500">
                Do not upload personal banking credentials, account numbers, or patient medical records.
              </p>
            </div>

            <div>
              <label htmlFor="rep-evidence" className="block text-xs font-medium text-slate-700">
                Verification notes (optional)
              </label>
              <textarea
                id="rep-evidence"
                rows={2}
                placeholder="Share an official directory link or additional context for the reviewer"
                value={form.supporting_evidence}
                onChange={(e) => updateField("supporting_evidence", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <ChevronLeft className="h-4 w-4" /> Back
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!form.representative_name.trim() || !finalDesignation || !form.official_email.trim() || !form.contact_phone.trim()) {
                    setErr("Please complete all required representative fields.");
                    return;
                  }
                  setErr(null);
                  setStep(3);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-navy-800"
              >
                Review claim <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* STAGE 3: REVIEW & SUBMIT */}
        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-navy-900">Review your claim before submission</h2>
            <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 sm:grid-cols-2">
              <div><span className="text-slate-500">Establishment:</span> <strong>{form.organization_name}</strong></div>
              <div><span className="text-slate-500">Category:</span> <strong>{form.category}{form.subcategory ? ` · ${form.subcategory}` : ""}</strong></div>
              <div className="sm:col-span-2"><span className="text-slate-500">Address:</span> <strong>{[form.physical_address, form.city, form.district, form.state, form.postal_code].filter(Boolean).join(", ")}</strong></div>
              <div><span className="text-slate-500">Representative:</span> <strong>{form.representative_name} ({finalDesignation})</strong></div>
              <div><span className="text-slate-500">Official email:</span> <strong>{form.official_email}</strong></div>
              <div><span className="text-slate-500">Phone:</span> <strong>{form.contact_phone}</strong></div>
              <div><span className="text-slate-500">Document attached:</span> <strong>{selectedFile ? selectedFile.name : "None"}</strong></div>
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={form.authorization_declared}
                onChange={(e) => updateField("authorization_declared", e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700"
              />
              <span>
                I declare that I am an authorized representative of <strong>{form.organization_name}</strong> and understand
                that live queue bookings will only activate after manual review and approval by a QueueLess administrator.
              </span>
            </label>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <ChevronLeft className="h-4 w-4" /> Back
              </button>
              <button
                type="button"
                disabled={submit.isPending || !form.authorization_declared}
                onClick={() => submit.mutate()}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-teal-600 disabled:opacity-50"
              >
                {submit.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                {submit.isPending ? "Submitting claim…" : "Submit Venue Claim"}
              </button>
            </div>
          </div>
        )}
      </div>

      {(myClaims?.items.length ?? 0) > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-navy-900">Your submitted venue claims</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {myClaims!.items.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className="font-medium text-navy-900">
                    {c.organization_name}{" "}
                    {c.reference_number && <span className="text-xs font-mono text-slate-400">({c.reference_number})</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {c.category}
                    {c.subcategory ? ` · ${c.subcategory}` : ""}
                    {c.city ? ` · ${c.city}` : ""}
                  </p>
                  {c.review_notes && <p className="mt-1 text-xs text-amber-800">Reviewer note: {c.review_notes}</p>}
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
