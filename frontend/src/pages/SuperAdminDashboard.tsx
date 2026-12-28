import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, CheckCircle2, ClipboardList, FileCheck2, ShieldAlert, XCircle } from "lucide-react";
import { api, ApiError } from "../services/api";

type Tab = "claims" | "organizations" | "audit";

export function SuperAdminDashboard() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("claims");
  const [includeDemo, setIncludeDemo] = useState(false);
  const [noteById, setNoteById] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const { data: claimsData, isLoading: claimsLoading } = useQuery({
    queryKey: ["superadmin-claims"],
    queryFn: () => api<{ items: any[] }>("/superadmin/claims"),
    enabled: tab === "claims",
  });

  const { data: orgsData, isLoading: orgsLoading } = useQuery({
    queryKey: ["superadmin-orgs", includeDemo],
    queryFn: () => api<{ items: any[] }>(`/superadmin/organizations?include_demo=${includeDemo}`),
    enabled: tab === "organizations",
  });

  const { data: auditData, isLoading: auditLoading } = useQuery({
    queryKey: ["superadmin-audit"],
    queryFn: () => api<{ items: any[] }>("/superadmin/audit-logs?limit=50"),
    enabled: tab === "audit",
  });

  const reviewClaim = useMutation({
    mutationFn: ({ id, decision, review_notes }: { id: string; decision: string; review_notes?: string }) =>
      api(`/superadmin/claims/${id}/review`, {
        method: "POST",
        body: { decision, review_notes: review_notes || null },
      }),
    onSuccess: (_data, vars) => {
      setErr(null);
      setFeedback(`Claim updated to ${vars.decision}.`);
      qc.invalidateQueries({ queryKey: ["superadmin-claims"] });
      qc.invalidateQueries({ queryKey: ["superadmin-orgs"] });
      qc.invalidateQueries({ queryKey: ["superadmin-audit"] });
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Could not review claim."),
  });

  const moderateOrg = useMutation({
    mutationFn: ({
      id,
      verification_status,
      status,
      notes,
    }: {
      id: string;
      verification_status?: string;
      status?: string;
      notes?: string;
    }) =>
      api(`/superadmin/organizations/${id}/moderate`, {
        method: "POST",
        body: { verification_status, status, notes: notes || null },
      }),
    onSuccess: (res: any) => {
      setErr(null);
      setFeedback(`Updated ${res.name} (${res.verification_status} / ${res.status}).`);
      qc.invalidateQueries({ queryKey: ["superadmin-orgs"] });
      qc.invalidateQueries({ queryKey: ["superadmin-audit"] });
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Could not moderate organization."),
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900">Platform Super-Admin</h1>
          <p className="text-xs text-slate-500">
            Review OpenStreetMap venue claims, verify or suspend organizations, and inspect platform audit history.
          </p>
        </div>
      </div>

      <div className="flex gap-1 border-b border-slate-200 overflow-x-auto" role="tablist">
        {(
          [
            ["claims", "Venue Claims", FileCheck2],
            ["organizations", "Organizations", Building2],
            ["audit", "Platform Audit", ClipboardList],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => {
              setTab(key);
              setFeedback(null);
              setErr(null);
            }}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm font-medium whitespace-nowrap ${
              tab === key
                ? "border-teal-700 text-navy-900"
                : "border-transparent text-slate-500 hover:text-navy-900"
            }`}
          >
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {err && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          {err}
        </div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          {feedback}
        </div>
      )}

      {/* TAB 1: VENUE CLAIMS */}
      {tab === "claims" && (
        <section className="space-y-3">
          {claimsLoading ? (
            <div className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ) : !claimsData?.items.length ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              No venue claims submitted yet.
            </div>
          ) : (
            <div className="space-y-3">
              {claimsData.items.map((c) => (
                <article key={c.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold text-navy-900">{c.organization_name}</h2>
                        {c.reference_number && (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-mono text-slate-600">
                            {c.reference_number}
                          </span>
                        )}
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-mono text-slate-500">
                          {c.osm_id}
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                            c.status === "APPROVED"
                              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                              : c.status === "REJECTED"
                              ? "bg-red-50 text-red-800 border border-red-200"
                              : "bg-amber-50 text-amber-900 border border-amber-200"
                          }`}
                        >
                          {c.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {c.category}
                        {c.subcategory ? ` · ${c.subcategory}` : ""} · {c.physical_address || "No address"}
                        {c.city ? `, ${c.city}` : ""}
                        {c.district ? `, ${c.district}` : ""}
                        {c.state ? `, ${c.state}` : ""}
                        {c.postal_code ? ` ${c.postal_code}` : ""}
                      </p>
                      <p className="text-xs font-mono text-slate-400">
                        Coords: {Number(c.latitude).toFixed(6)}, {Number(c.longitude).toFixed(6)}
                      </p>
                    </div>
                  </div>

                  <div className="grid gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700 sm:grid-cols-2">
                    <div>
                      <span className="text-slate-500">Representative:</span>{" "}
                      <strong>{c.representative_name}</strong> ({c.designation})
                    </div>
                    <div>
                      <span className="text-slate-500">Official contact:</span>{" "}
                      <strong>{c.official_email}</strong> · {c.contact_phone}
                    </div>
                    {c.registration_number && (
                      <div>
                        <span className="text-slate-500">Registration #:</span> <strong>{c.registration_number}</strong>
                      </div>
                    )}
                    {c.supporting_evidence && (
                      <div className="sm:col-span-2">
                        <span className="text-slate-500">Verification notes:</span> {c.supporting_evidence}
                      </div>
                    )}
                    {c.documents?.length > 0 && (
                      <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
                        <span className="text-slate-500">Private documents:</span>
                        {c.documents.map((d: any) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={async () => {
                              const token = (await import("../stores/auth")).useAuthStore.getState().accessToken;
                              const res = await fetch(`/api/v1/claims/documents/${d.id}`, {
                                headers: token ? { Authorization: `Bearer ${token}` } : {},
                                credentials: "include",
                              });
                              if (!res.ok) return;
                              const blob = await res.blob();
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement("a");
                              a.href = url;
                              a.download = d.original_filename;
                              a.click();
                              URL.revokeObjectURL(url);
                            }}
                            className="rounded border border-teal-300 bg-teal-50 px-2 py-0.5 font-medium text-teal-800 hover:bg-teal-100"
                          >
                            {d.original_filename} ({Math.round(d.size_bytes / 1024)} KB)
                          </button>
                        ))}
                      </div>
                    )}
                    {c.review_notes && (
                      <div className="sm:col-span-2 text-amber-900">
                        <span className="font-medium">Previous review note:</span> {c.review_notes}
                      </div>
                    )}
                  </div>

                  {(c.status === "PENDING" || c.status === "UNDER_REVIEW" || c.status === "CORRECTIONS_REQUESTED") && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        placeholder="Optional review note / correction request…"
                        value={noteById[c.id] || ""}
                        onChange={(e) => setNoteById((prev) => ({ ...prev, [c.id]: e.target.value }))}
                        className="flex-1 min-w-[220px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={reviewClaim.isPending}
                        onClick={() =>
                          reviewClaim.mutate({ id: c.id, decision: "APPROVED", review_notes: noteById[c.id] })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve &amp; Activate
                      </button>
                      <button
                        type="button"
                        disabled={reviewClaim.isPending}
                        onClick={() =>
                          reviewClaim.mutate({
                            id: c.id,
                            decision: "CORRECTIONS_REQUESTED",
                            review_notes: noteById[c.id] || "Please provide additional official verification details.",
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        <ShieldAlert className="h-3.5 w-3.5" /> Request Corrections
                      </button>
                      <button
                        type="button"
                        disabled={reviewClaim.isPending}
                        onClick={() =>
                          reviewClaim.mutate({ id: c.id, decision: "REJECTED", review_notes: noteById[c.id] })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: ORGANIZATIONS */}
      {tab === "organizations" && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">
              Only VERIFIED and ACTIVE organizations appear in public customer discovery.
            </p>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={includeDemo}
                onChange={(e) => setIncludeDemo(e.target.checked)}
                className="rounded border-slate-300"
              />
              Show demo organizations
            </label>
          </div>
          {orgsLoading ? (
            <div className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ) : !orgsData?.items.length ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              No non-demo organizations registered yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {orgsData.items.map((o) => (
                <div
                  key={o.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-navy-900">{o.name}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">{o.type}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          o.verification_status === "VERIFIED"
                            ? "bg-emerald-50 text-emerald-800"
                            : o.verification_status === "REJECTED"
                            ? "bg-red-50 text-red-800"
                            : "bg-amber-50 text-amber-900"
                        }`}
                      >
                        {o.verification_status}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          o.status === "ACTIVE" ? "bg-teal-50 text-teal-800" : "bg-red-50 text-red-700"
                        }`}
                      >
                        {o.status}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 truncate">{o.address}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {o.verification_status !== "VERIFIED" && (
                      <button
                        type="button"
                        disabled={moderateOrg.isPending}
                        onClick={() =>
                          moderateOrg.mutate({ id: o.id, verification_status: "VERIFIED", status: "ACTIVE" })
                        }
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600"
                      >
                        Verify &amp; Activate
                      </button>
                    )}
                    {o.status === "ACTIVE" ? (
                      <button
                        type="button"
                        disabled={moderateOrg.isPending}
                        onClick={() => moderateOrg.mutate({ id: o.id, status: "SUSPENDED" })}
                        className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100"
                      >
                        Suspend
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={moderateOrg.isPending}
                        onClick={() => moderateOrg.mutate({ id: o.id, status: "ACTIVE" })}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-navy-900 hover:bg-slate-50"
                      >
                        Reactivate
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: AUDIT LOGS */}
      {tab === "audit" && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          {auditLoading ? (
            <div className="h-32 animate-pulse bg-white" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Time</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Action</th>
                    <th className="px-4 py-2.5">Resource</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(auditData?.items || []).map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2 text-slate-500 whitespace-nowrap">
                        {new Date(a.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2 font-medium text-navy-900">{a.actor}</td>
                      <td className="px-4 py-2 font-mono text-teal-800">{a.action}</td>
                      <td className="px-4 py-2 text-slate-600">
                        {a.resource_type} {a.resource_id ? `(${String(a.resource_id).slice(0, 8)})` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
