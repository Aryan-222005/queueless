import { useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";

const schema = z.object({
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});
type FormData = z.infer<typeof schema>;

const DEMO_ACCOUNTS = [
  { label: "Customer (Aarav)", email: "customer@demo.queueless.dev", dest: "/app" },
  { label: "Hospital Staff", email: "staff.hospital@demo.queueless.dev", dest: "/staff" },
  { label: "Hospital Admin", email: "admin.hospital@demo.queueless.dev", dest: "/admin" },
  { label: "Bank Admin", email: "admin.bank@demo.queueless.dev", dest: "/admin" },
  { label: "Platform Super Admin", email: "superadmin@demo.queueless.dev", dest: "/superadmin" },
];

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setSession, pendingQueueId } = useAuthStore();
  const [serverError, setServerError] = useState<string | null>(null);

  const { register, handleSubmit, setValue, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  });

  const from = (location.state as { from?: string } | null)?.from;

  const onSubmit = async (values: FormData) => {
    setServerError(null);
    try {
      const data = await api("/auth/login", { method: "POST", body: values });
      setSession(data.user, data.access_token);
      if (pendingQueueId) {
        navigate("/app", { replace: true });
        return;
      }
      if (from) {
        navigate(from, { replace: true });
        return;
      }
      const isAdmin = data.user.memberships.some((m: any) => m.role === "ADMIN");
      const isStaff = data.user.memberships.length > 0;
      navigate(
        data.user.is_superadmin ? "/superadmin" : isAdmin ? "/admin" : isStaff ? "/staff" : "/app",
        { replace: true },
      );
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : "Unable to sign in right now.");
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-12 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Sign in to QueueLess</h1>
        <p className="mt-1 text-sm text-slate-600">
          {pendingQueueId ? "Sign in to finish getting your token." : "Track your queue and arrival time."}
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm" noValidate>
        {serverError && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {serverError}
          </div>
        )}
        <div>
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            {...register("email")}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600"
          />
          {errors.email && <p className="mt-1 text-xs text-red-600">{errors.email.message}</p>}
        </div>
        <div>
          <label htmlFor="password" className="block text-sm font-medium text-slate-700">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            {...register("password")}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600"
          />
          {errors.password && <p className="mt-1 text-xs text-red-600">{errors.password.message}</p>}
        </div>
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-navy-900 py-2.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
        >
          {isSubmitting ? "Signing in…" : "Sign in"}
        </button>
        <p className="text-center text-sm text-slate-600">
          New to QueueLess? <Link to="/register" className="font-medium text-teal-700 hover:underline">Create an account</Link>
        </p>
      </form>

      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Development-only demo accounts (password: DemoPass123!)
        </p>
        <div className="grid grid-cols-2 gap-2">
          {DEMO_ACCOUNTS.map((acc) => (
            <button
              key={acc.email}
              type="button"
              onClick={() => {
                setValue("email", acc.email);
                setValue("password", "DemoPass123!");
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 hover:border-teal-500 hover:text-navy-900"
            >
              {acc.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
