import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock } from "lucide-react";
import { api, ApiError } from "../services/api";
import { useLocationStore } from "../stores/location";

export function RegisterOrgPage() {
  const qc = useQueryClient();
  const { location } = useLocationStore();
  const [form, setForm] = useState({
    name: "",
    organization_type: "HOSPITAL",
    physical_address: "",
    locality: location?.city || "",
    latitude: location ? String(location.lat) : "",
    longitude: location ? String(location.lng) : "",
    timezone: "Asia/Kolkata",
    contact_phone: "",
    website: "",
    description: "",
  });
  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const { data: subs } = useQuery({
    queryKey: ["my-org-submissions"],
    queryFn: () => api<{ items: any[] }>("/organizations/my-submissions"),
  });

  const submit = useMutation({
    mutationFn: () =>
      api("/organizations/register", {
        method: "POST",
        body: {
          ...form,
          latitude: Number(form.latitude),
          longitude: Number(form.longitude),
          contact_phone: form.contact_phone.trim() || null,
          website: form.website.trim() || null,
          description: form.description.trim() || null,
        },
      }),
    onSuccess: (res: any) => {
      setErr(null);
      setSuccess(res.message);
      setForm({ ...form, name: "", physical_address: "", description: "", contact_phone: "", website: "" });
      qc.invalidateQueries({ queryKey: ["my-org-submissions"] });
    },
    onError: (e) => {
      setSuccess(null);
      setErr(e instanceof ApiError ? e.message : "Could not submit organization.");
    },
  });

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 space-y-6">
      <div>
        <Link to="/app" className="text-xs font-medium text-teal-700 hover:underline">← Back to services</Link>
        <h1 className="mt-2 text-2xl font-bold text-navy-900">Register your organization</h1>
        <p className="mt-1 text-sm text-slate-600">
          Onboard a real hospital, bank branch, university office, government centre, or service desk onto QueueLess. New submissions start as <strong>Pending verification</strong> and accept live customer bookings once verified.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm"
      >
        {err && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">{err}</div>}
        {success && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">Organization name *</label>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. City Care Clinic" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Category *</label>
            <select value={form.organization_type} onChange={(e) => setForm({ ...form, organization_type: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="HEALTHCARE">Healthcare</option>
              <option value="BANK">Banking</option>
              <option value="GOVERNMENT">Government & Public Services</option>
              <option value="UTILITIES">Utilities Customer Service</option>
              <option value="EDUCATION">Education</option>
              <option value="SERVICE_CENTRE">Service Centre</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700">Physical address *</label>
          <input required value={form.physical_address} onChange={(e) => setForm({ ...form, physical_address: e.target.value })}
            placeholder="Full street address, city, postal code" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs font-medium text-slate-700">Locality / City</label>
            <input value={form.locality} onChange={(e) => setForm({ ...form, locality: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Latitude *</label>
            <input required type="number" step="any" value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Longitude *</label>
            <input required type="number" step="any" value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">Contact phone (optional)</label>
            <input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Website (optional)</label>
            <input value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} placeholder="https://…"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
        </div>

        <button type="submit" disabled={submit.isPending}
          className="rounded-lg bg-navy-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50">
          {submit.isPending ? "Submitting…" : "Submit for verification"}
        </button>
      </form>

      {(subs?.items.length ?? 0) > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-navy-900">Your organization submissions</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {subs!.items.map((s) => (
              <li key={s.id} className="flex items-center justify-between py-2.5">
                <div>
                  <p className="font-medium text-navy-900">{s.name}</p>
                  <p className="text-xs text-slate-500">{s.address}</p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  <Clock className="h-3 w-3" /> {s.verification_status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
