import { useEffect, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "./components/Layout";
import { LandingPage } from "./pages/LandingPage";
import { HowItWorksPage } from "./pages/HowItWorksPage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";
import { HomePage } from "./pages/HomePage";
import { ActiveTokenPage } from "./pages/ActiveTokenPage";
import { FavouritesPage, HistoryPage, NotificationsPage, ProfilePage } from "./pages/CustomerPages";
import { StaffDashboard } from "./pages/StaffDashboard";
import { AdminDashboard } from "./pages/AdminDashboard";
import { SuperAdminDashboard } from "./pages/SuperAdminDashboard";
import { RegisterOrgPage } from "./pages/RegisterOrgPage";
import { ClaimVenuePage } from "./pages/ClaimVenuePage";
import { NotFoundPage, UnauthorizedPage } from "./pages/ErrorPages";
import { useAuthStore } from "./stores/auth";
import { refreshAccessToken } from "./services/api";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, retry: 1 },
  },
});

function RequireAuth({ children, role }: { children: ReactNode; role?: "STAFF" | "ADMIN" | "SUPERADMIN" }) {
  const { user, initialized } = useAuthStore();
  const location = useLocation();

  if (!initialized) {
    return <div className="mx-auto max-w-4xl px-4 py-12 text-sm text-slate-500">Loading session…</div>;
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  if (role === "STAFF" && user.memberships.length === 0) {
    return <Navigate to="/unauthorized" replace />;
  }
  if (role === "ADMIN" && !user.memberships.some((m) => m.role === "ADMIN")) {
    return <Navigate to="/unauthorized" replace />;
  }
  if (role === "SUPERADMIN" && !user.is_superadmin) {
    return <Navigate to="/unauthorized" replace />;
  }
  return <>{children}</>;
}

export function App() {
  useEffect(() => {
    refreshAccessToken();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/" element={<LandingPage />} />
            <Route path="/how-it-works" element={<HowItWorksPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/app" element={<HomePage />} />
            <Route path="/register-org" element={<RequireAuth><RegisterOrgPage /></RequireAuth>} />
            <Route path="/claim-venue" element={<RequireAuth><ClaimVenuePage /></RequireAuth>} />
            <Route path="/token/:tokenId" element={<RequireAuth><ActiveTokenPage /></RequireAuth>} />
            <Route path="/history" element={<RequireAuth><HistoryPage /></RequireAuth>} />
            <Route path="/favourites" element={<RequireAuth><FavouritesPage /></RequireAuth>} />
            <Route path="/notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
            <Route path="/profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
            <Route path="/staff" element={<RequireAuth role="STAFF"><StaffDashboard /></RequireAuth>} />
            <Route path="/admin" element={<RequireAuth role="ADMIN"><AdminDashboard /></RequireAuth>} />
            <Route path="/superadmin" element={<RequireAuth role="SUPERADMIN"><SuperAdminDashboard /></RequireAuth>} />
            <Route path="/unauthorized" element={<UnauthorizedPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
