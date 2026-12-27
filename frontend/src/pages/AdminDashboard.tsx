import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Plus } from "lucide-react";
import { api, ApiError } from "../services/api";

type Tab = "overview" | "departments" | "services" | "counters" | "staff" | "analytics" | "audit" | "settings";

export function AdminDashboard() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const { data: orgsData, isLoading } = useQuery({
    queryKey: ["admin-orgs"],
    queryFn: () => api<{ items: { id: string; name: string; type: string }[] }>("/admin/orgs"),
  });

  const orgs = orgsData?.items || [];
  const orgId = selectedOrgId || orgs[0]?.id || "";

  const { data: overview } = useQuery({
    queryKey: ["admin-overview", orgId],
    queryFn: () => api<any>(`/admin/orgs/${orgId}/overview`),
    enabled: Boolean(orgId),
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
    queryKey: ["admin-analytics", orgId],
    queryFn: () => api<any>(`/admin/orgs/${orgId}/analytics`),
    enabled: Boolean(orgId) && tab === "analytics",
  });

  const { data: auditLogs } = useQuery({
    queryKey: ["admin-audit", orgId],
    queryFn: () => api<{ total: number; items: any[] }>(`/admin/orgs/${orgId}/audit-logs?limit=50`),
    enabled: Boolean(orgId) && tab === "audit",
  });

  const { data: orgDetail } = useQuery({
    queryKey: ["admin-org-detail", orgId],
    queryFn: () => api<any>(`/admin/orgs/${orgId}`),
    enabled: Boolean(orgId) && tab === "settings",
  });

  // Inline create form states
  const [deptForm, setDeptForm] = useState({ name: "", department_code: "", location_note: "" });
  const [svcForm, setSvcForm] = useState({
    department_id: "", name: "", service_code: "", default_service_duration: 8, maximum_capacity: 100, check_in_buffer: 5, no_show_grace_period: 5,
  });
  const [counterForm, setCounterForm] = useState({ department_id: "", counter_name: "", queue_id: "", staff_id: "" });
  const [staffForm, setStaffForm] = useState({ full_name: "", email: "", password: "", role: "STAFF" as "STAFF" | "ADMIN" });

  const mutate = useMutation({
    mutationFn: ({ path, method = "POST", body }: { path: string; method?: string; body?: any }) =>
      api(path, { method, body }),
    onSuccess: () => {
      setErr(null);
      setMsg("Saved.");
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

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900">{overview?.organization.name || "Admin"}</h1>
          <p className="text-xs text-slate-500">
            Organization administration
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
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Active departments", value: overview.active_departments },
              { label: "Open queues", value: overview.active_queues },
              { label: "Customers waiting", value: overview.today.current_waiting },
              { label: "Open counters", value: `${overview.open_counters} / ${overview.total_counters}` },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-500">{m.label}</p>
                <p className="mt-1 text-2xl font-bold text-navy-900">{m.value}</p>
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
            {(depts?.items || []).map((d: any) => (
              <div key={d.id} className="px-5 py-3.5 flex justify-between items-center">
                <div>
                  <p className="text-sm font-semibold text-navy-900">{d.name} <span className="text-xs font-normal text-slate-500">({d.department_code})</span></p>
                  {d.location_note && <p className="text-xs text-slate-500">{d.location_note}</p>}
                </div>
                <span className="text-xs font-medium text-emerald-700">{d.status}</span>
              </div>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutate.mutate({
                path: `/admin/orgs/${orgId}/departments`,
                body: { ...deptForm, department_code: deptForm.department_code.toUpperCase() },
              });
              setDeptForm({ name: "", department_code: "", location_note: "" });
            }}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-navy-900 flex items-center gap-1.5"><Plus className="h-4 w-4" /> Add department</h2>
            <input required placeholder="Department name" value={deptForm.name} onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder="Code (e.g. CARDIO)" value={deptForm.department_code} onChange={(e) => setDeptForm({ ...deptForm, department_code: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase" />
            <input placeholder="Location note (e.g. Floor 2, Wing B)" value={deptForm.location_note} onChange={(e) => setDeptForm({ ...deptForm, location_note: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <button type="submit" disabled={mutate.isPending} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
              Create department
            </button>
          </form>
        </div>
      )}

      {/* SERVICES & QUEUES */}
      {tab === "services" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {(services?.items || []).map((s: any) => (
              <div key={s.id} className="px-5 py-3.5 space-y-1">
                <div className="flex justify-between items-center">
                  <p className="text-sm font-semibold text-navy-900">{s.name} <span className="text-xs font-normal text-slate-500">· {s.department}</span></p>
                  <span className="text-xs font-medium text-slate-700">Prefix {s.queue.token_prefix}</span>
                </div>
                <p className="text-xs text-slate-500">
                  Capacity {s.queue.maximum_capacity} · Avg {s.queue.default_service_duration}m · Buffer {s.queue.check_in_buffer}m · Grace {s.queue.no_show_grace_period}m
                </p>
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
            {/* Customizable category-specific quick templates */}
            {(() => {
              const orgType = (orgs.find((m) => m.id === orgId)?.type || "OTHER").toUpperCase();
              const templatesByType: Record<string, Array<{ name: string; code: string; duration: number; buffer: number }>> = {
                HEALTHCARE: [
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
                GOVERNMENT: [
                  { name: "Certificate Collection", code: "CRT", duration: 5, buffer: 5 },
                  { name: "Document Submission", code: "SUB", duration: 10, buffer: 5 },
                  { name: "Citizen Services Desk", code: "CIT", duration: 8, buffer: 5 },
                ],
                OFFICE: [
                  { name: "Visitor Reception", code: "REC", duration: 5, buffer: 3 },
                  { name: "Scheduled Appointments", code: "APT", duration: 12, buffer: 5 },
                  { name: "Customer Support", code: "SUP", duration: 8, buffer: 5 },
                ],
              };
              const list = templatesByType[orgType] || templatesByType.OFFICE;
              return (
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-slate-500">Quick templates (click to prefill &amp; customize):</p>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((tpl) => (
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
              );
            })()}
            <select required value={svcForm.department_id} onChange={(e) => setSvcForm({ ...svcForm, department_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Select department…</option>
              {(depts?.items || []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <input required placeholder="Service name" value={svcForm.name} onChange={(e) => setSvcForm({ ...svcForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input required placeholder="Token code (2–6 chars, e.g. ECG)" value={svcForm.service_code} onChange={(e) => setSvcForm({ ...svcForm, service_code: e.target.value })}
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
              <div key={c.id} className="px-5 py-3.5 space-y-1">
                <div className="flex justify-between">
                  <p className="text-sm font-semibold text-navy-900">{c.counter_name} · <span className="font-normal text-slate-500">{c.department}</span></p>
                  <span className="text-xs font-medium text-slate-700">{c.status}</span>
                </div>
                <p className="text-xs text-slate-500">Queues: {c.queues.join(", ") || "None"} · Staff: {c.staff.join(", ") || "Unassigned"}</p>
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
              {(depts?.items || []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <input required placeholder="Counter name (e.g. Room 4)" value={counterForm.counter_name} onChange={(e) => setCounterForm({ ...counterForm, counter_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={counterForm.queue_id} onChange={(e) => setCounterForm({ ...counterForm, queue_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Assign queue (optional)…</option>
              {(services?.items || []).map((s: any) => <option key={s.queue.id} value={s.queue.id}>{s.name}</option>)}
            </select>
            <select value={counterForm.staff_id} onChange={(e) => setCounterForm({ ...counterForm, staff_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">Assign staff (optional)…</option>
              {(staff?.items || []).map((u: any) => <option key={u.user_id} value={u.user_id}>{u.full_name}</option>)}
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
              <div key={m.user_id} className="flex items-center justify-between px-5 py-3.5">
                <div>
                  <p className="text-sm font-semibold text-navy-900">{m.full_name} <span className="text-xs font-normal text-slate-500">({m.role})</span></p>
                  <p className="text-xs text-slate-500">{m.email}</p>
                </div>
                <span className={`text-xs font-medium ${m.status === "ACTIVE" ? "text-emerald-700" : "text-slate-400"}`}>{m.status}</span>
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
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              Showing real database records from <strong>{analytics.range.start}</strong> to <strong>{analytics.range.end}</strong>
              {analytics.is_demo ? " (includes seeded demonstration history)" : ""}.
            </p>
            <button
              type="button"
              onClick={async () => {
                const token = (await import("../stores/auth")).useAuthStore.getState().accessToken;
                const res = await fetch(`/api/v1/admin/orgs/${orgId}/analytics/export.csv`, {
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
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Avg wait time", value: analytics.avg_wait_minutes != null ? `${analytics.avg_wait_minutes} min` : "—" },
              { label: "Avg service time", value: analytics.avg_service_minutes != null ? `${analytics.avg_service_minutes} min` : "—" },
              { label: "Completed services", value: analytics.completed },
              { label: "No-show rate", value: analytics.no_show_rate != null ? `${(analytics.no_show_rate * 100).toFixed(1)}%` : "—" },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-500">{m.label}</p>
                <p className="mt-1 text-2xl font-bold text-navy-900">{m.value}</p>
              </div>
            ))}
          </div>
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
                    <Bar dataKey="tokens" fill="#0F172A" name="Total tokens" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="completed" fill="#0D9488" name="Completed" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-navy-900">Department performance</h2>
              <ul className="divide-y divide-slate-100 text-sm">
                {analytics.departments.map((d: any) => (
                  <li key={d.name} className="flex justify-between py-2.5">
                    <span className="font-medium text-navy-900">{d.name}</span>
                    <span className="text-xs text-slate-600">
                      {d.completed}/{d.tokens} completed · Avg wait {d.avg_wait_minutes ?? "—"}m
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {tab === "audit" && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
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
              {(auditLogs?.items || []).map((a: any) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5 text-slate-500">{new Date(a.created_at).toLocaleString()}</td>
                  <td className="px-4 py-2.5 font-medium text-navy-900">{a.actor}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-700">{a.action}</td>
                  <td className="px-4 py-2.5 text-slate-500">{a.resource_type}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
    latitude: org.latitude ?? "",
    longitude: org.longitude ?? "",
    timezone: org.timezone || "Asia/Kolkata",
    contact_phone: org.contact_phone || "",
    late_policy: org.late_policy || { allow_extension_requests: true, max_extension_minutes: 15 },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...form,
          latitude: form.latitude === "" ? null : Number(form.latitude),
          longitude: form.longitude === "" ? null : Number(form.longitude),
        });
      }}
      className="max-w-2xl rounded-xl border border-slate-200 bg-white p-6 space-y-4"
    >
      <h2 className="text-sm font-semibold text-navy-900">Organization &amp; destination coordinates</h2>
      <div>
        <label className="block text-xs font-medium text-slate-700">Name</label>
        <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>
      <div>
        <label className="block text-xs font-medium text-slate-700">Physical address</label>
        <input required value={form.physical_address} onChange={(e) => setForm({ ...form, physical_address: e.target.value })}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-700">Latitude</label>
          <input type="number" step="any" value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700">Longitude</label>
          <input type="number" step="any" value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-700">Time zone (IANA)</label>
          <input required value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700">Desk contact phone</label>
          <input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>
      <button type="submit" disabled={busy} className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
        {busy ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}
