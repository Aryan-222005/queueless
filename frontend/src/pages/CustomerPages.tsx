import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, Heart, Trash2 } from "lucide-react";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";
import { TokenStatusBadge } from "../components/StatusBadge";
import type { NotificationItem, ShortcutItem, TokenView } from "../types/api";

export function HistoryPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["token-history"],
    queryFn: () => api<{ items: any[] }>("/tokens/history?limit=30"),
  });

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 space-y-4">
      <h1 className="text-xl font-bold text-navy-900">Token history</h1>
      {isLoading ? (
        <div className="h-40 animate-pulse rounded-xl bg-white border border-slate-200" />
      ) : !data?.items.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          You have not booked any tokens yet.{" "}
          <Link to="/app" className="font-medium text-teal-700 hover:underline">Find a service</Link>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <ul className="divide-y divide-slate-100">
            {data.items.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div>
                  <div className="flex items-center gap-2.5">
                    <Link to={`/token/${t.id}`} className="text-sm font-bold text-navy-900 hover:underline">
                      {t.token_number}
                    </Link>
                    <TokenStatusBadge status={t.status} />
                  </div>
                  <p className="mt-0.5 text-sm text-slate-700">
                    {t.service} · <span className="text-slate-500">{t.organization}</span>
                  </p>
                </div>
                <p className="text-xs text-slate-500">{new Date(t.created_at).toLocaleString()}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function FavouritesPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["shortcuts"],
    queryFn: () => api<{ favourites: ShortcutItem[]; recent: ShortcutItem[] }>("/me/shortcuts"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/me/favourites/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shortcuts"] }),
  });

  const book = useMutation({
    mutationFn: (queueId: string) =>
      api<TokenView>("/tokens", {
        method: "POST",
        body: { queue_id: queueId },
        headers: { "Idempotency-Key": `fav-${queueId}-${Date.now()}` },
      }),
    onSuccess: (tok) => navigate(`/token/${tok.id}`),
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Could not book token."),
  });

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 space-y-4">
      <h1 className="text-xl font-bold text-navy-900">Saved services</h1>
      {err && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{err}</div>}
      {isLoading ? (
        <div className="h-32 animate-pulse rounded-xl bg-white border border-slate-200" />
      ) : !data?.favourites.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-2">
          <Heart className="mx-auto h-6 w-6 text-slate-300" />
          <p className="text-sm text-slate-600">No favourite services yet.</p>
          <p className="text-xs text-slate-500">Tap the heart icon next to any service to repeat it in one click.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {data.favourites.map((s) => (
            <div key={s.service_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <p className="text-sm font-semibold text-navy-900">{s.name}</p>
                <p className="text-xs text-slate-500">{s.organization} · {s.department}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={book.isPending}
                  onClick={() => book.mutate(s.queue_id)}
                  className="rounded-lg bg-navy-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-navy-800"
                >
                  Get Token
                </button>
                <button
                  type="button"
                  aria-label="Remove favourite"
                  onClick={() => remove.mutate(s.service_id)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const { data, isLoading } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api<{ unread: number; items: NotificationItem[] }>("/me/notifications?limit=50"),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["notifications"] });
    qc.invalidateQueries({ queryKey: ["notifications-count"] });
  };

  const markAll = useMutation({
    mutationFn: () => api("/me/notifications/read", { method: "POST" }),
    onSuccess: refresh,
  });

  const delOne = useMutation({
    mutationFn: (id: string) => api(`/me/notifications/${id}`, { method: "DELETE" }),
    onSuccess: (_, id) => {
      setSelected((prev) => prev.filter((x) => x !== id));
      refresh();
    },
  });

  const delBulk = useMutation({
    mutationFn: (ids: string[]) => api("/me/notifications/delete-bulk", { method: "POST", body: { ids } }),
    onSuccess: () => {
      setSelected([]);
      refresh();
    },
  });

  const delAll = useMutation({
    mutationFn: () => api("/me/notifications", { method: "DELETE" }),
    onSuccess: () => {
      setSelected([]);
      refresh();
    },
  });

  const items = data?.items || [];
  const allSelected = items.length > 0 && selected.length === items.length;
  const toggleOne = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-navy-900">Notifications</h1>
        <div className="flex flex-wrap items-center gap-2">
          {(data?.unread ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => markAll.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <CheckCheck className="h-3.5 w-3.5" /> Mark all read
            </button>
          )}
          {items.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setSelected(allSelected ? [] : items.map((i) => i.id))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {allSelected ? "Deselect all" : "Select all"}
              </button>
              {selected.length > 0 && (
                <button
                  type="button"
                  disabled={delBulk.isPending}
                  onClick={() => {
                    if (window.confirm(`Delete ${selected.length} selected notification(s)?`)) {
                      delBulk.mutate(selected);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete selected ({selected.length})
                </button>
              )}
              <button
                type="button"
                disabled={delAll.isPending}
                onClick={() => {
                  if (window.confirm("Delete all notifications? Your tokens and history will not be affected.")) {
                    delAll.mutate();
                  }
                }}
                className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
              >
                Delete all
              </button>
            </>
          )}
        </div>
      </div>
      {isLoading ? (
        <div className="h-40 animate-pulse rounded-xl bg-white border border-slate-200" />
      ) : !items.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-2">
          <Bell className="mx-auto h-6 w-6 text-slate-300" />
          <p className="text-sm text-slate-600">No notifications yet.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {items.map((n) => (
            <div key={n.id} className={`flex items-start gap-3 px-5 py-4 ${n.read ? "" : "bg-teal-50/40"}`}>
              <input
                type="checkbox"
                checked={selected.includes(n.id)}
                onChange={() => toggleOne(n.id)}
                aria-label={`Select notification ${n.title}`}
                className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-navy-900">{n.title}</p>
                  <span className="shrink-0 text-xs text-slate-400">
                    {new Date(n.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">{n.message}</p>
                {n.link && (
                  <Link to={n.link} className="mt-2 inline-block text-xs font-medium text-teal-700 hover:underline">
                    View details →
                  </Link>
                )}
              </div>
              <button
                type="button"
                aria-label={`Delete notification ${n.title}`}
                disabled={delOne.isPending}
                onClick={() => delOne.mutate(n.id)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProfilePage() {
  const { user, setUser } = useAuthStore();
  const [fullName, setFullName] = useState(user?.full_name || "");
  const [phone, setPhone] = useState(user?.phone || "");
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const { data: prefs, refetch: refetchPrefs } = useQuery({
    queryKey: ["prefs"],
    queryFn: () => api<{ turn_approaching: boolean; departure_reminders: boolean; browser_notifications: boolean }>("/me/preferences"),
  });

  const saveProfile = useMutation({
    mutationFn: () => api("/me/profile", { method: "PATCH", body: { full_name: fullName, phone: phone || null } }),
    onSuccess: (updated) => {
      setUser(updated);
      setSavedMsg("Profile updated.");
    },
  });

  const savePrefs = useMutation({
    mutationFn: (next: { turn_approaching: boolean; departure_reminders: boolean; browser_notifications: boolean }) =>
      api("/me/preferences", { method: "PUT", body: next }),
    onSuccess: () => refetchPrefs(),
  });

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 space-y-6">
      <h1 className="text-xl font-bold text-navy-900">Profile &amp; preferences</h1>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-sm font-semibold text-navy-900">Account details</h2>
        {savedMsg && <p className="text-xs text-emerald-700">{savedMsg}</p>}
        <div>
          <label htmlFor="p-name" className="block text-xs font-medium text-slate-700">Full name</label>
          <input id="p-name" value={fullName} onChange={(e) => setFullName(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label htmlFor="p-email" className="block text-xs font-medium text-slate-700">Email</label>
          <input id="p-email" value={user?.email || ""} disabled
            className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500" />
        </div>
        <div>
          <label htmlFor="p-phone" className="block text-xs font-medium text-slate-700">Phone (optional)</label>
          <input id="p-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91-..."
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <button
          type="button"
          disabled={saveProfile.isPending}
          onClick={() => saveProfile.mutate()}
          className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800"
        >
          {saveProfile.isPending ? "Saving…" : "Save changes"}
        </button>
      </div>

      {prefs && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-sm font-semibold text-navy-900">In-app notifications</h2>
          {[
            { key: "turn_approaching" as const, label: "Notify when my turn is approaching (3 or fewer ahead)" },
            { key: "departure_reminders" as const, label: "Notify when I should leave or if I am running late" },
            { key: "browser_notifications" as const, label: "Enable browser notifications while this tab is open" },
          ].map(({ key, label }) => (
            <label key={key} className="flex items-center gap-3 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={prefs[key]}
                onChange={(e) => savePrefs.mutate({ ...prefs, [key]: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
