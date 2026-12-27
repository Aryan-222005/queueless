import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Briefcase, Clock, Compass, Heart, LogOut, ShieldCheck, User, WifiOff } from "lucide-react";
import { BrandMark } from "./Brand";
import { LocationPickerModal, LocationPill } from "./LocationSelector";
import { useAuthStore } from "../stores/auth";
import { api } from "../services/api";

export function AppLayout() {
  const { user, clearSession } = useAuthStore();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [offline, setOffline] = useState(!navigator.onLine);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  const { data: notifs } = useQuery({
    queryKey: ["notifications-count"],
    queryFn: () => api<{ unread: number }>("/me/notifications?limit=1"),
    enabled: Boolean(user),
    refetchInterval: 30_000,
  });

  const isStaff = Boolean(user?.memberships.length);
  const isAdmin = Boolean(user?.memberships.some((m) => m.role === "ADMIN"));

  const handleLogout = async () => {
    navigate("/", { replace: true });
    try {
      await api("/auth/logout", { method: "POST", headers: { "X-Requested-With": "queueless" } });
    } catch {
      // clear locally regardless
    }
    clearSession();
    qc.clear();
  };

  const navCls = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive ? "bg-slate-100 text-navy-900" : "text-slate-600 hover:bg-slate-50 hover:text-navy-900"
    }`;

  return (
    <div className="min-h-screen flex flex-col bg-canvas">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4">
          <div className="flex items-center gap-3 md:gap-5 min-w-0">
            <Link to={user ? "/app" : "/"} aria-label="QueueLess Home" className="shrink-0">
              <BrandMark />
            </Link>
            <LocationPill />
            {user && (
              <nav className="hidden md:flex items-center gap-1" aria-label="Main navigation">
                <NavLink to="/app" end className={navCls}>
                  <Compass className="h-4 w-4" /> Services
                </NavLink>
                <NavLink to="/history" className={navCls}>
                  <Clock className="h-4 w-4" /> History
                </NavLink>
                <NavLink to="/favourites" className={navCls}>
                  <Heart className="h-4 w-4" /> Favourites
                </NavLink>
                {isStaff && (
                  <NavLink to="/staff" className={navCls}>
                    <Briefcase className="h-4 w-4" /> Staff Desk
                  </NavLink>
                )}
                {isAdmin && (
                  <NavLink to="/admin" className={navCls}>
                    <ShieldCheck className="h-4 w-4" /> Admin
                  </NavLink>
                )}
                {user.is_superadmin && (
                  <NavLink to="/superadmin" className={navCls}>
                    <ShieldCheck className="h-4 w-4 text-teal-700" /> Platform
                  </NavLink>
                )}
              </nav>
            )}
          </div>

          <div className="flex items-center gap-2">
            {user ? (
              <>
                <Link
                  to="/notifications"
                  aria-label="Notifications"
                  className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-navy-900"
                >
                  <Bell className="h-4 w-4" />
                  {(notifs?.unread ?? 0) > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-teal-600 px-1 text-[10px] font-semibold text-white">
                      {notifs!.unread > 9 ? "9+" : notifs!.unread}
                    </span>
                  )}
                </Link>
                <Link
                  to="/profile"
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  <User className="h-4 w-4 text-slate-500" />
                  <span className="max-w-[130px] truncate">{user.full_name}</span>
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Sign out"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-navy-900"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </>
            ) : (
              <>
                <Link to="/how-it-works" className="hidden md:inline-block whitespace-nowrap px-3 py-1.5 text-sm font-medium text-slate-600 hover:text-navy-900">
                  How it works
                </Link>
                <Link to="/login" className="whitespace-nowrap shrink-0 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-100">
                  Sign in
                </Link>
                <Link to="/register" className="whitespace-nowrap shrink-0 rounded-lg bg-navy-900 px-3 sm:px-3.5 py-1.5 text-xs sm:text-sm font-medium text-white hover:bg-navy-800">
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
        {offline && (
          <div className="border-t border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-900 flex items-center justify-center gap-1.5">
            <WifiOff className="h-3.5 w-3.5" /> You are offline. Queue positions and travel estimates may be outdated.
          </div>
        )}
      </header>

      <main className="flex-1 pb-20 md:pb-8">
        <Outlet />
      </main>

      {user && (
        <nav
          aria-label="Mobile navigation"
          className="fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white md:hidden"
        >
          <div className="grid grid-cols-5 h-14 text-[11px] font-medium">
            <NavLink to="/app" end className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
              <Compass className="h-4 w-4" /> Services
            </NavLink>
            <NavLink to="/history" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
              <Clock className="h-4 w-4" /> History
            </NavLink>
            <NavLink to="/notifications" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
              <Bell className="h-4 w-4" /> Alerts
            </NavLink>
            {isStaff ? (
              <NavLink to="/staff" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
                <Briefcase className="h-4 w-4" /> Desk
              </NavLink>
            ) : (
              <NavLink to="/favourites" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
                <Heart className="h-4 w-4" /> Saved
              </NavLink>
            )}
            {isAdmin ? (
              <NavLink to="/admin" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
                <ShieldCheck className="h-4 w-4" /> Admin
              </NavLink>
            ) : (
              <NavLink to="/profile" className={({ isActive }) => `flex flex-col items-center justify-center gap-0.5 ${isActive ? "text-teal-700" : "text-slate-500"}`}>
                <User className="h-4 w-4" /> Profile
              </NavLink>
            )}
          </div>
        </nav>
      )}
      <LocationPickerModal />
    </div>
  );
}
