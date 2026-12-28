import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Archive, Download, MapPin, Pencil, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import L from "leaflet";
import { api, ApiError } from "../services/api";

type Tab = "overview" | "departments" | "services" | "counters" | "staff" | "analytics" | "audit" | "settings";

const PIN_ICON = L.divIcon({
  className: "",
  html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 2px 4px rgba(15,23,42,0.45));">
    <svg viewBox="0 0 24 24" width="28" height="28" fill="#0F172A" stroke="#14B8A6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
      <circle cx="12" cy="10" r="3" fill="#ffffff" stroke="none"></circle>
    </svg>
  </div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 28],
});

const ORG_META: Record<string, { deptPh: string; deptCodePh: string; svcCodePh: string; counterPh: string; customerTerm: string; notice?: string }> = {
  HEALTHCARE: { deptPh: "e.g. General Medicine, Cardiology", deptCodePh: "OPD", svcCodePh: "OPD", counterPh: "e.g. Room 4", customerTerm: "Patients", notice: "Emergency cases must follow authorized clinical triage rather than remote FIFO queues." },
  HOSPITAL: { deptPh: "e.g. General Medicine, Cardiology", deptCodePh: "OPD", svcCodePh: "OPD", counterPh: "e.g. Room 4", customerTerm: "Patients", notice: "Emergency cases must follow authorized clinical triage rather than remote FIFO queues." },
  BANK: { deptPh: "e.g. Teller Operations, Account Services", deptCodePh: "TEL", svcCodePh: "KYC", counterPh: "e.g. Desk 3", customerTerm: "Customers", notice: "Do not collect account numbers, PINs, or banking passwords in queue forms." },
  GOVERNMENT: { deptPh: "e.g. Citizen Services, Revenue", deptCodePh: "CIT", svcCodePh: "CRT", counterPh: "e.g. Window 1", customerTerm: "Citizens" },
  UTILITIES: { deptPh: "e.g. Billing Desk, New Connections", deptCodePh: "BIL", svcCodePh: "PWR", counterPh: "e.g. Counter 2", customerTerm: "Consumers", notice: "Public customer service centres only. Do not list substations or power infrastructure." },
  EDUCATION: { deptPh: "e.g. Admissions, Registrar Office", deptCodePh: "ADM", svcCodePh: "FEE", counterPh: "e.g. Window 2", customerTerm: "Students" },
  UNIVERSITY: { deptPh: "e.g. Admissions, Registrar Office", deptCodePh: "ADM", svcCodePh: "FEE", counterPh: "e.g. Window 2", customerTerm: "Students" },
  SERVICE_CENTRE: { deptPh: "e.g. Repair Intake, Warranty Desk", deptCodePh: "REP", svcCodePh: "WRN", counterPh: "e.g. Desk 2", customerTerm: "Customers" },
  OFFICE: { deptPh: "e.g. Reception, Customer Support", deptCodePh: "REC", svcCodePh: "SUP", counterPh: "e.g. Desk 1", customerTerm: "Visitors" },
};

const TEMPLATES_BY_TYPE: Record<string, Array<{ name: string; code: string; duration: number; buffer: number }>> = {
  HEALTHCARE: [
    { name: "General OPD Consultation", code: "OPD", duration: 10, buffer: 5 },
    { name: "Diagnostics & Lab", code: "LAB", duration: 7, buffer: 5 },
    { name: "Pharmacy Pickup", code: "PHR", duration: 5, buffer: 3 },
    { name: "Billing Desk", code: "BIL", duration: 5, buffer: 5 },
  ],
  HOSPITAL: [
    { name: "General OPD Consultation", code: "OPD", duration: 10, buffer: 5 },
    { name: "Diagnostics & Lab", code: "LAB", duration: 7, buffer: 5 },
    { name: "Pharmacy Pickup", code: "PHR", duration: 5, buffer: 3 },
    { name: "Billing Desk", code: "BIL", duration: 5, buffer: 5 },
  ],
  BANK: [
    { name: "Cash Deposit & Withdrawal", code: "CSH", duration: 6, buffer: 5 },
    { name: "KYC Update", code: "KYC", duration: 9, buffer: 5 },
    { name: "Account Opening", code: "ACC", duration: 15, buffer: 5 },
    { name: "Loan Enquiries", code: "LON", duration: 12, buffer: 5 },
  ],
  GOVERNMENT: [
    { name: "Certificate Collection", code: "CRT", duration: 5, buffer: 5 },
    { name: "Document Submission", code: "SUB", duration: 10, buffer: 5 },
    { name: "Citizen Services Desk", code: "CIT", duration: 8, buffer: 5 },
  ],
  UTILITIES: [
    { name: "Bill Payment", code: "BIL", duration: 4, buffer: 5 },
    { name: "Billing & Meter Complaints", code: "CMP", duration: 10, buffer: 5 },
    { name: "New Connection / Load Change", code: "CON", duration: 15, buffer: 5 },
    { name: "Name Transfer & Support", code: "SUP", duration: 8, buffer: 5 },
  ],
  UNIVERSITY: [
    { name: "Admissions Desk", code: "ADM", duration: 10, buffer: 5 },
    { name: "Fee Payment & Accounts", code: "FEE", duration: 6, buffer: 5 },
    { name: "Document Verification", code: "DOC", duration: 8, buffer: 5 },
  ],
  EDUCATION: [
    { name: "Admissions Desk", code: "ADM", duration: 10, buffer: 5 },
    { name: "Fee Payment & Accounts", code: "FEE", duration: 6, buffer: 5 },
    { name: "Document Verification", code: "DOC", duration: 8, buffer: 5 },
  ],
  SERVICE_CENTRE: [
    { name: "Device Repair Submission", code: "REP", duration: 10, buffer: 5 },
    { name: "Device Collection", code: "COL", duration: 5, buffer: 3 },
    { name: "Warranty Claims", code: "WRN", duration: 12, buffer: 5 },
    { name: "Technical Support", code: "SUP", duration: 8, buffer: 5 },
  ],
  OFFICE: [
    { name: "Visitor Reception", code: "REC", duration: 5, buffer: 3 },
    { name: "Scheduled Appointments", code: "APT", duration: 12, buffer: 5 },
    { name: "Customer Support", code: "SUP", duration: 8, buffer: 5 },
  ],
};

function isoOffset(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

export function AdminDashboard() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Analytics range presets
  const [rangeStart, setRangeStart] = useState(() => isoOffset(6));
  const [rangeEnd, setRangeEnd] = useState(() => isoOffset(0));

  // Audit search
  const [auditSearch, setAuditSearch] = useState("");

  // Inline edit states
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [deptForm, setDeptForm] = useState({ name: "", department_code: "", location_note: "" });
  const [svcForm, setSvcForm] = useState({
    department_id: "", name: "", service_code: "", default_service_duration: 8, maximum_capacity: 100,
    daily_limit: "" as string | number, reopen_threshold: "" as string | number, auto_reopen_enabled: true,
    check_in_buffer: 5, no_show_grace_period: 5,
  });
  const [counterForm, setCounterForm] = useState({ department_id: "", counter_name: "", queue_id: "", staff_id: "" });
  const [staffForm, setStaffForm] = useState({ full_name: "", email: "", password: "", role: "STAFF" as "STAFF" | "ADMIN" });

  const { data: orgsData, isLoading } = useQuery({
    queryKey: ["admin-orgs"],
    queryFn: () => api<{ items: { id: string; name: string; type: string }[] }>("/admin/orgs"),
  });

  const orgs = orgsData?.items || [];
  const orgId = selectedOrgId || orgs[0]?.id || "";
  const orgType = (orgs.find((o) => o.id === orgId)?.type || "OFFICE").toUpperCase();
  const orgMeta = ORG_META[orgType] || ORG_META.OFFICE;

  const { data: overview } = useQuery({
    queryKey: ["admin-overview", orgId],
    queryFn: () => api<any>(`/admin/orgs/${orgId}/overview`),
    enabled: Boolean(orgId),
    refetchInterval: 25_000,
  });

  const { data: depts } = useQuery({
    queryKey: ["admin-depts", orgId],
    queryFn: () => api<{ items: any[] }>(`/admin/orgs/${orgId}/departments`),
    enabled: Boolean(orgId) && ["departments", "services", "counters"].includes(tab),
  });

  const { data: services } = useQuery({
    queryKey: ["admin-services", orgId],
    queryFn: () => api<{ items: any[] }>(`/admin/orgs/${orgId}/services`),
    enabled: Boolean(orgId) && ["services", "counters"].includes(tab),
  });

  const { data: counters } = useQuery({
    queryKey: ["admin-counters", orgId],
    queryFn: () => api<{ items: any[] }>(`/admin/orgs/${orgId}/counters`),
    enabled: Boolean(orgId) && tab === "counters",
  });

  const { data: staff } = useQuery({
    queryKey: ["admin-staff", orgId],
    queryFn: () => api<{ items: any[] }>(`/admin/orgs/${orgId}/staff`),
    enabled: Boolean(orgId) && ["staff", "counters"].includes(tab),
  });

  const { data: analytics } = useQuery({
    queryKey: ["admin-analytics", orgId, rangeStart, rangeEnd],
    queryFn: () => api<any>(`/admin/orgs/${orgId}/analytics?start=${rangeStart}&end=${rangeEnd}`),
    enabled: Boolean(orgId) && tab === "analytics",
  });

  const { data: auditLogs } = useQuery({
    queryKey: ["admin-audit", orgId, auditSearch],
    queryFn: () =>
      api<{ total: number; items: any[] }>(
        `/admin/orgs/${orgId}/audit-logs?limit=50${auditSearch.trim() ? `&q=${encodeURIComponent(auditSearch.trim())}` : ""}`
      ),
    enabled: Boolean(orgId) && tab === "audit",
  });

  const { data: orgDetail } = useQuery({
    queryKey: ["admin-org-detail", orgId],
    queryFn: () => api<any>(`/admin/orgs/${orgId}`),
    enabled: Boolean(orgId) && tab === "settings",
  });

  const mutate = useMutation({
    mutationFn: ({ path, method = "POST", body }: { path: string; method?: string; body?: any }) =>
      api(path, { method, body }),
    onSuccess: () => {
      setErr(null);
      setMsg("Changes saved.");
      qc.invalidateQueries({ queryKey: ["admin-overview", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-depts", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-services", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-counters", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-staff", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-audit", orgId] });
      qc.invalidateQueries({ queryKey: ["admin-org-detail", orgId] });
    },
    onError: (e) => {
      setMsg(null);
      setErr(e instanceof ApiError ? e.message : "Operation failed.");
    },
  });

  if (isLoading) {
    return <div className="mx-auto max-w-6xl px-4 py-8"><div className="h-64 animate-pulse rounded-xl bg-white border border-slate-200" /></div>;
  }

  if (!orgId) {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center">
        <h1 className="text-xl font-bold text-navy-900">Administrator Dashboard</h1>
        <p className="mt-2 text-sm text-slate-600">You do not administer any organizations.</p>
      </div>
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "departments", label: "Departments" },
    { id: "services", label: "Services & Queues" },
    { id: "counters", label: "Counters" },
    { id: "staff", label: "Staff" },
    { id: "analytics", label: "Analytics" },
    { id: "audit", label: "Audit Logs" },
    { id: "settings", label: "Settings" },
  ];

  const tplList = TEMPLATES_BY_TYPE[orgType] || TEMPLATES_BY_TYPE.OFFICE;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900">{overview?.organization.name || "Admin"}</h1>
          <p className="text-xs text-slate-500">
            {orgType.charAt(0) + orgType.slice(1).toLowerCase()} administration
            {overview?.organization.is_demo ? " · Seeded demonstration data" : ""}
          </p>
        </div>
        {orgs.length > 1 && (
          <select
            value={orgId}
            onChange={(e) => setSelectedOrgId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          >
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        )}
      </div>

      {orgMeta.notice && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-700">
          {orgMeta.notice}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              setMsg(null);
              setErr(null);
            }}
            className={`shrink-0 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
              tab === t.id
                ? "border-navy-900 text-navy-900"
                : "border-transparent text-slate-500 hover:text-navy-900"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {err && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{err}</div>}
      {msg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">{msg}</div>}

      {/* OVERVIEW */}
      {tab === "overview" && overview && (
        <div className="space-y-5">
          {overview.alerts?.length > 0 && (
            <div className="space-y-2">
              {overview.alerts.map((a: any, i: number) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => a.tab && setTab(a.tab)}
                  className={`flex w-full items-center gap-2 rounded-lg border px-3.5 py-2 text-left text-xs font-medium ${
                    a.level === "error"
                      ? "border-red-200 bg-red-50 text-red-900"
                      : a.level === "warning"
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-slate-50 text-slate-700"
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{a.message}</span>
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: "Active departments", value: overview.active_departments },
              { label: "Open queues", value: overview.active_queues },
              { label: `${orgMeta.customerTerm} waiting`, value: overview.today.current_waiting },
              { label: "Open / Paused / Closed", value: `${overview.open_counters} / ${overview.paused_counters ?? 0} / ${overview.closed_counters ?? 0}` },
              { label: "Completed today", value: overview.today.completed },
              { label: "No-shows today", value: overview.today.no_show },
              { label: "Avg wait today", value: overview.today.avg_wait_minutes != null ? `${overview.today.avg_wait_minutes} min` : "—" },
              { label: "Pending late requests", value: overview.pending_late_requests ?? 0 },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-500">{m.label}</p>
                <p className="mt-1 text-xl font-bold text-navy-900">{m.value}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Queue</th>
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Waiting</th>
                  <th className="px-4 py-3">Est. wait</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.queues.map((q: any) => (
                  <tr key={q.id}>
                    <td className="px-4 py-3 font-medium text-navy-900">{q.name}</td>
                    <td className="px-4 py-3 text-slate-600">{q.department}</td>
                    <td className="px-4 py-3">{q.summary.waiting}</td>
                    <td className="px-4 py-3">{q.summary.estimated_wait_minutes != null ? `${q.summary.estimated_wait_minutes} min` : "—"}</td>
                    <td className="px-4 py-3 font-medium">{q.summary.status}</td>
                    <td className="px-4 py-3 text-right space-x-1">
                      {(["OPEN", "PAUSED", "CLOSED"] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={q.summary.status === st || mutate.isPending}
                          onClick={() => mutate.mutate({ path: `/admin/orgs/${orgId}/queues/${q.id}/status`, body: { status: st } })}
                          className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        >
                          {st}
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* DEPARTMENTS */}
      {tab === "departments" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {!(depts?.items.length) ? (
              <p className="p-6 text-center text-sm text-slate-500">No departments created yet.</p>
            ) : (
              depts.items.map((d: any) => (
                <div key={d.id} className="px-5 py-3.5 flex flex-wrap justify-between items-center gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-navy-900">
                      {d.name} <span className="text-xs font-normal text-slate-500">({d.department_code})</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      {d.location_note ? `${d.location_note} · ` : ""}
                      {d.services_count ?? 0} service(s) · {d.counters_count ?? 0} counter(s) · {d.active_tokens ?? 0} active token(s)
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${d.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : d.status === "ARCHIVED" ? "bg-slate-100 text-slate-500" : "bg-amber-50 text-amber-800"}`}>
                      {d.status}
                    </span>
                    <button
                      type="button"
                      title="Edit department"
                      onClick={() => {
                        setEditingDeptId(d.id);
                        setDeptForm({ name: d.name, department_code: d.department_code, location_note: d.location_note || "" });
                      }}
                      className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-navy-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    {d.status !== "ARCHIVED" ? (
                      <button
                        type="button"
                        title="Archive department"
                        onClick={() => {
                          if (window.confirm(`Archive '${d.name}'? Existing history is preserved.`)) {
                            mutate.mutate({ path: `/admin/orgs/${orgId}/departments/${d.id}/status`, body: { status: "ARCHIVED" } });
                          }
                        }}
                        className="rounded p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-800"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        title="Restore department"
                        onClick={() => mutate.mutate({ path: `/admin/orgs/${orgId}/departments/${d.id}/status`, body: { status: "ACTIVE" } })}
                        className="rounded p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Delete unused department"
                      onClick={() => {
                        if (window.confirm(`Permanently delete unused department '${d.name}'?`)) {
                          mutate.mutate({ path: `/admin/orgs/${orgId}/departments/${d.id}`, method: "DELETE" });
                        }
                      }}
                      className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const body = { ...deptForm, department_code: deptForm.department_code.toUpperCase() };
              if (editingDeptId) {
                mutate.mutate({ path: `/admin/orgs/${orgId}/departments/${editingDeptId}`, method: "PUT", body });
                setEditingDeptId(null);
              } else {
                mutate.mutate({ path: `/admin/orgs/${orgId}/departments`, body });
              }
              setDeptForm({ name: "", department_code: "", location_note: "" });
            }}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5">
              <Plus className="h-4 w-4" /> {editingDeptId ? "Edit department" : "Add department"}
            </h2>
            <input required placeholder={orgMeta.deptPh} value={deptForm.name} onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder={`Code (e.g. ${orgMeta.deptCodePh})`} value={deptForm.department_code} onChange={(e) => setDeptForm({ ...deptForm, department_code: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase" />
            <input placeholder="Location note (e.g. Ground Floor, Wing A)" value={deptForm.location_note} onChange={(e) => setDeptForm({ ...deptForm, location_note: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <div className="flex gap-2">
              <button type="submit" disabled={mutate.isPending} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
                {editingDeptId ? "Save changes" : "Create department"}
              </button>
              {editingDeptId && (
                <button type="button" onClick={() => { setEditingDeptId(null); setDeptForm({ name: "", department_code: "", location_note: "" }); }}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600">
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* SERVICES & QUEUES */}
      {tab === "services" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {(services?.items || []).map((s: any) => (
              <div key={s.id} className="px-5 py-3.5 flex flex-wrap justify-between items-center gap-2">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-navy-900">
                    {s.name} <span className="text-xs font-normal text-slate-500">· {s.department}</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    Prefix {s.queue.token_prefix} · Cap {s.queue.maximum_capacity} · Avg {s.queue.default_service_duration}m · Buffer {s.queue.check_in_buffer}m · Grace {s.queue.no_show_grace_period}m
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600">{s.status}</span>
                  {s.status !== "ARCHIVED" ? (
                    <button type="button" title="Archive service" onClick={() => {
                      if (window.confirm(`Archive '${s.name}'?`)) mutate.mutate({ path: `/admin/orgs/${orgId}/services/${s.id}/status`, body: { status: "ARCHIVED" } });
                    }} className="rounded p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-800"><Archive className="h-3.5 w-3.5" /></button>
                  ) : (
                    <button type="button" title="Restore service" onClick={() => mutate.mutate({ path: `/admin/orgs/${orgId}/services/${s.id}/status`, body: { status: "ACTIVE" } })}
                      className="rounded p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"><RotateCcw className="h-3.5 w-3.5" /></button>
                  )}
                  <button type="button" title="Delete unused service" onClick={() => {
                    if (window.confirm(`Delete unused service '${s.name}'?`)) mutate.mutate({ path: `/admin/orgs/${orgId}/services/${s.id}`, method: "DELETE" });
                  }} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutate.mutate({
                path: `/admin/orgs/${orgId}/services`,
                body: { ...svcForm, service_code: svcForm.service_code.toUpperCase() },
              });
              setSvcForm({ ...svcForm, name: "", service_code: "" });
            }}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5"><Plus className="h-4 w-4" /> Add service &amp; queue</h2>
            <div className="space-y-1">
              <p className="text-[11px] font-medium text-slate-500">Quick templates (click to prefill):</p>
              <div className="flex flex-wrap gap-1.5">
                {tplList.map((tpl) => (
                  <button
                    key={tpl.code}
                    type="button"
                    onClick={() =>
                      setSvcForm((prev) => ({
                        ...prev,
                        name: tpl.name,
                        service_code: tpl.code,
                        default_service_duration: tpl.duration,
                        check_in_buffer: tpl.buffer,
                      }))
                    }
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-500 hover:text-navy-900"
                  >
                    + {tpl.name}
                  </button>
                ))}
              </div>
            </div>
            <select required value={svcForm.department_id} onChange={(e) => setSvcForm({ ...svcForm, department_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Select department…</option>
              {(depts?.items || []).filter((d: any) => d.status !== "ARCHIVED").map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <input required placeholder="Service name" value={svcForm.name} onChange={(e) => setSvcForm({ ...svcForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder={`Token code (2–6 chars, e.g. ${orgMeta.svcCodePh})`} value={svcForm.service_code} onChange={(e) => setSvcForm({ ...svcForm, service_code: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase" />
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-slate-600">Default duration (m)
                <input type="number" min={1} value={svcForm.default_service_duration} onChange={(e) => setSvcForm({ ...svcForm, default_service_duration: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Max capacity
                <input type="number" min={1} value={svcForm.maximum_capacity} onChange={(e) => setSvcForm({ ...svcForm, maximum_capacity: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-slate-600">Arrival buffer (m)
                <input type="number" min={0} value={svcForm.check_in_buffer} onChange={(e) => setSvcForm({ ...svcForm, check_in_buffer: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Grace period (m)
                <input type="number" min={0} value={svcForm.no_show_grace_period} onChange={(e) => setSvcForm({ ...svcForm, no_show_grace_period: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
              </label>
            </div>
            <button type="submit" disabled={mutate.isPending} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
              Create service
            </button>
          </form>
        </div>
      )}

      {/* COUNTERS */}
      {tab === "counters" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {(counters?.items || []).map((c: any) => (
              <div key={c.id} className="px-5 py-3.5 flex flex-wrap justify-between items-center gap-2">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-navy-900">{c.counter_name} · <span className="font-normal text-slate-500">{c.department}</span></p>
                  <p className="text-xs text-slate-500">Queues: {c.queues.join(", ") || "None"} · Staff: {c.staff.join(", ") || "Unassigned"}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-700">{c.status}</span>
                  {c.status !== "ARCHIVED" ? (
                    <button type="button" title="Archive counter" onClick={() => mutate.mutate({ path: `/admin/orgs/${orgId}/counters/${c.id}/status`, body: { status: "ARCHIVED" } })}
                      className="rounded p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-800"><Archive className="h-3.5 w-3.5" /></button>
                  ) : (
                    <button type="button" title="Restore counter" onClick={() => mutate.mutate({ path: `/admin/orgs/${orgId}/counters/${c.id}/status`, body: { status: "CLOSED" } })}
                      className="rounded p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"><RotateCcw className="h-3.5 w-3.5" /></button>
                  )}
                  <button type="button" title="Delete unused counter" onClick={() => {
                    if (window.confirm(`Delete unused counter '${c.counter_name}'?`)) mutate.mutate({ path: `/admin/orgs/${orgId}/counters/${c.id}`, method: "DELETE" });
                  }} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutate.mutate({
                path: `/admin/orgs/${orgId}/counters`,
                body: {
                  department_id: counterForm.department_id,
                  counter_name: counterForm.counter_name,
                  queue_ids: counterForm.queue_id ? [counterForm.queue_id] : [],
                  staff_ids: counterForm.staff_id ? [counterForm.staff_id] : [],
                },
              });
              setCounterForm({ ...counterForm, counter_name: "" });
            }}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5"><Plus className="h-4 w-4" /> Add counter</h2>
            <select required value={counterForm.department_id} onChange={(e) => setCounterForm({ ...counterForm, department_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Select department…</option>
              {(depts?.items || []).filter((d: any) => d.status !== "ARCHIVED").map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <input required placeholder={orgMeta.counterPh} value={counterForm.counter_name} onChange={(e) => setCounterForm({ ...counterForm, counter_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={counterForm.queue_id} onChange={(e) => setCounterForm({ ...counterForm, queue_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Assign queue (optional)…</option>
              {(services?.items || []).filter((s: any) => s.status !== "ARCHIVED").map((s: any) => <option key={s.queue.id} value={s.queue.id}>{s.name}</option>)}
            </select>
            <select value={counterForm.staff_id} onChange={(e) => setCounterForm({ ...counterForm, staff_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Assign staff (optional)…</option>
              {(staff?.items || []).filter((u: any) => u.status === "ACTIVE").map((u: any) => <option key={u.user_id} value={u.user_id}>{u.full_name}</option>)}
            </select>
            <button type="submit" disabled={mutate.isPending} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
              Create counter
            </button>
          </form>
        </div>
      )}

      {/* STAFF */}
      {tab === "staff" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {(staff?.items || []).map((m: any) => (
              <div key={m.user_id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
                <div>
                  <p className="text-sm font-semibold text-navy-900">{m.full_name} <span className="text-xs font-normal text-slate-500">({m.role})</span></p>
                  <p className="text-xs text-slate-500">{m.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium ${m.status === "ACTIVE" ? "text-emerald-700" : "text-slate-400"}`}>{m.status}</span>
                  <button
                    type="button"
                    onClick={() =>
                      mutate.mutate({
                        path: `/admin/orgs/${orgId}/staff/${m.user_id}/status?status=${m.status === "ACTIVE" ? "DISABLED" : "ACTIVE"}`,
                      })
                    }
                    className="rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {m.status === "ACTIVE" ? "Deactivate" : "Activate"}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutate.mutate({ path: `/admin/orgs/${orgId}/staff`, body: staffForm });
              setStaffForm({ full_name: "", email: "", password: "", role: "STAFF" });
            }}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5"><Plus className="h-4 w-4" /> Add staff member</h2>
            <input required placeholder="Full name" value={staffForm.full_name} onChange={(e) => setStaffForm({ ...staffForm, full_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required type="email" placeholder="Email" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required type="password" minLength={8} placeholder="Temporary password (min 8 chars)" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={staffForm.role} onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value as any })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="STAFF">Staff / Counter Operator</option>
              <option value="ADMIN">Administrator</option>
            </select>
            <button type="submit" disabled={mutate.isPending} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
              Add member
            </button>
          </form>
        </div>
      )}

      {/* ANALYTICS */}
      {tab === "analytics" && analytics && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {[["Today", 0, 0], ["Yesterday", 1, 1], ["Last 7d", 6, 0], ["Last 30d", 29, 0]].map(([label, startOff, endOff]) => (
                <button
                  key={label as string}
                  type="button"
                  onClick={() => {
                    setRangeStart(isoOffset(startOff as number));
                    setRangeEnd(isoOffset(endOff as number));
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  {label}
                </button>
              ))}
              <span className="ml-2 text-slate-500">
                {analytics.range.start} → {analytics.range.end}{analytics.is_demo ? " (demo data)" : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                const token = (await import("../stores/auth")).useAuthStore.getState().accessToken;
                const res = await fetch(`/api/v1/admin/orgs/${orgId}/analytics/export.csv?start=${rangeStart}&end=${rangeEnd}`, {
                  headers: token ? { Authorization: `Bearer ${token}` } : {},
                  credentials: "include",
                });
                if (!res.ok) return;
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `queueless-analytics-${analytics.range.start}-${analytics.range.end}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: "Total tokens", value: analytics.total_tokens },
              { label: "Avg wait time", value: analytics.avg_wait_minutes != null ? `${analytics.avg_wait_minutes} min` : "—" },
              { label: "Median wait", value: analytics.median_wait_minutes != null ? `${analytics.median_wait_minutes} min` : "—" },
              { label: "Avg service time", value: analytics.avg_service_minutes != null ? `${analytics.avg_service_minutes} min` : "—" },
              { label: "No-show rate*", value: analytics.no_show_rate != null ? `${(analytics.no_show_rate * 100).toFixed(1)}%` : "—" },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-500">{m.label}</p>
                <p className="mt-1 text-xl font-bold text-navy-900">{m.value}</p>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-500">*No-show rate = No-shows ÷ (Completed + No-shows).</p>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-navy-900">Tokens by day</h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analytics.daily}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="tokens" fill="#0F172A" name="Total tokens" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="completed" fill="#0D9488" name="Completed" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-navy-900">Peak hours</h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analytics.peak_hours}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="hour" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="tokens" fill="#0D9488" name="Tokens created" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {tab === "audit" && (
        <div className="space-y-3">
          <div className="relative max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              placeholder="Search action or resource…"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs"
            />
          </div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            {!(auditLogs?.items.length) ? (
              <p className="p-6 text-center text-sm text-slate-500">No audit logs match this filter.</p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Resource</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.items.map((a: any) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">{new Date(a.created_at).toLocaleString()}</td>
                      <td className="px-4 py-2.5 font-medium text-navy-900">{a.actor}</td>
                      <td className="px-4 py-2.5 font-mono text-teal-800">{a.action}</td>
                      <td className="px-4 py-2.5 text-slate-600">{a.resource_type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* SETTINGS */}
      {tab === "settings" && orgDetail && (
        <OrgSettingsForm org={orgDetail} busy={mutate.isPending} onSave={(body) => mutate.mutate({ path: `/admin/orgs/${orgId}`, method: "PUT", body })} />
      )}
    </div>
  );
}

function OrgSettingsForm({ org, busy, onSave }: { org: any; busy: boolean; onSave: (body: any) => void }) {
  const [form, setForm] = useState({
    name: org.name || "",
    description: org.description || "",
    physical_address: org.physical_address || "",
    locality: org.locality || "",
    latitude: org.latitude ?? 27.1767,
    longitude: org.longitude ?? 78.0081,
    timezone: org.timezone || "Asia/Kolkata",
    contact_phone: org.contact_phone || "",
    late_policy: org.late_policy || { allow_extension_requests: true, max_extension_minutes: 15 },
  });
  const [showAdvancedCoords, setShowAdvancedCoords] = useState(false);
  const [suggestedAddress, setSuggestedAddress] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const leafletRef = useRef<{ map: L.Map; marker: L.Marker } | null>(null);

  useEffect(() => {
    if (!mapRef.current || leafletRef.current) return;
    const lat = Number(form.latitude) || 27.1767;
    const lng = Number(form.longitude) || 78.0081;
    const map = L.map(mapRef.current, { zoomControl: true }).setView([lat, lng], 16);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);
    const marker = L.marker([lat, lng], { draggable: true, icon: PIN_ICON }).addTo(map);
    marker.on("dragend", async () => {
      const pos = marker.getLatLng();
      const nextLat = Number(pos.lat.toFixed(6));
      const nextLng = Number(pos.lng.toFixed(6));
      setForm((prev) => ({ ...prev, latitude: nextLat, longitude: nextLng }));
      // Optional suggestion only: never auto-overwrite manually edited physical_address
      try {
        const rev = await api<{ display_name?: string; label?: string }>(`/places/reverse?lat=${nextLat}&lng=${nextLng}`);
        const addr = rev.display_name || rev.label;
        if (addr) setSuggestedAddress(addr);
      } catch {
        setSuggestedAddress(null);
      }
    });
    leafletRef.current = { map, marker };
    return () => {
      map.remove();
      leafletRef.current = null;
    };
  }, []);

  const restoreSavedPin = () => {
    const lat = Number(org.latitude ?? 27.1767);
    const lng = Number(org.longitude ?? 78.0081);
    setForm((prev) => ({ ...prev, latitude: lat, longitude: lng }));
    setSuggestedAddress(null);
    if (leafletRef.current) {
      leafletRef.current.marker.setLatLng([lat, lng]);
      leafletRef.current.map.setView([lat, lng], 16);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setLocalError(null);
        const lat = Number(form.latitude);
        const lng = Number(form.longitude);
        if (Number.isNaN(lat) || lat < -90 || lat > 90 || Number.isNaN(lng) || lng < -180 || lng > 180) {
          setLocalError("Please select valid coordinates on the map.");
          return;
        }
        onSave({ ...form, latitude: lat, longitude: lng });
      }}
      className="max-w-3xl rounded-xl border border-slate-200 bg-white p-6 space-y-5"
    >
      <div>
        <h2 className="text-sm font-semibold text-navy-900">Organization &amp; destination settings</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Confirmed details here take highest priority over public map data and are never overwritten by automatic refreshes.
        </p>
      </div>

      {localError && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{localError}</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs font-medium text-slate-700">Public organization name</label>
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700">Area / locality</label>
          <input value={form.locality} onChange={(e) => setForm({ ...form, locality: e.target.value })}
            placeholder="e.g. Dayalbagh, Agra" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-700">Complete physical address (street, landmark, city, state, PIN)</label>
        <input required value={form.physical_address} onChange={(e) => setForm({ ...form, physical_address: e.target.value })}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-700">Public description / arrival instructions</label>
        <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder="e.g. Enter through Gate 2 near the reception desk."
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 text-teal-700" /> Customer entrance pin (drag to adjust)
          </label>
          <div className="flex items-center gap-2 text-xs">
            <button type="button" onClick={restoreSavedPin} className="text-slate-600 hover:underline">Restore saved pin</button>
            <button type="button" onClick={() => setShowAdvancedCoords((v) => !v)} className="text-teal-700 hover:underline">
              {showAdvancedCoords ? "Hide coordinates" : "Advanced coordinates"}
            </button>
          </div>
        </div>
        <div ref={mapRef} className="h-56 w-full rounded-xl border border-slate-200 overflow-hidden" />
        {suggestedAddress && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs text-teal-900">
            <span className="truncate">Suggested address for moved pin: <strong>{suggestedAddress}</strong></span>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" onClick={() => { setForm((prev) => ({ ...prev, physical_address: suggestedAddress })); setSuggestedAddress(null); }}
                className="rounded bg-teal-700 px-2 py-1 font-medium text-white hover:bg-teal-800">Use suggestion</button>
              <button type="button" onClick={() => setSuggestedAddress(null)} className="text-slate-600 hover:underline">Dismiss</button>
            </div>
          </div>
        )}
        {showAdvancedCoords && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] text-slate-600">Latitude</label>
              <input type="number" step="any" value={form.latitude}
                onChange={(e) => {
                  const v = e.target.value;
                  setForm({ ...form, latitude: v });
                  if (leafletRef.current && !Number.isNaN(Number(v))) leafletRef.current.marker.setLatLng([Number(v), Number(form.longitude)]);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] text-slate-600">Longitude</label>
              <input type="number" step="any" value={form.longitude}
                onChange={(e) => {
                  const v = e.target.value;
                  setForm({ ...form, longitude: v });
                  if (leafletRef.current && !Number.isNaN(Number(v))) leafletRef.current.marker.setLatLng([Number(form.latitude), Number(v)]);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-700">Time zone (IANA)</label>
          <input required value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700">Public desk contact phone</label>
          <input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
            placeholder="+91 562 222 0000" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <p className="mt-1 text-[11px] text-slate-500">Shown to customers. Does not change your private login email or account credentials.</p>
        </div>
      </div>

      <button type="submit" disabled={busy} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50">
        {busy ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}
