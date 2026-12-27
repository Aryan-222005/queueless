import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/auth";

const schema = z.object({
  full_name: z.string().min(2, "Enter your full name."),
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters."),
});
type FormData = z.infer<typeof schema>;

export function RegisterPage() {
  const navigate = useNavigate();
  const { setSession, pendingQueueId } = useAuthStore();
  const [serverError, setServerError] = useState<string | null>(null);

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  });

  const onSubmit = async (values: FormData) => {
    setServerError(null);
    try {
      const data = await api("/auth/register", { method: "POST", body: values });
      setSession(data.user, data.access_token);
      navigate("/app", { replace: true });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : "Could not create account.");
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-12 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Create your account</h1>
        <p className="mt-1 text-sm text-slate-600">
          {pendingQueueId
            ? "Create an account to immediately continue your booking."
            : "Only your name and email are needed — no SMS fees or OTP delays."}
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm" noValidate>
        {serverError && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {serverError}
          </div>
        )}
        <div>
          <label htmlFor="full_name" className="block text-sm font-medium text-slate-700">Full name</label>
          <input id="full_name" type="text" autoComplete="name" {...register("full_name")}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          {errors.full_name && <p className="mt-1 text-xs text-red-600">{errors.full_name.message}</p>}
        </div>
        <div>
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">Email</label>
          <input id="email" type="email" autoComplete="email" {...register("email")}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          {errors.email && <p className="mt-1 text-xs text-red-600">{errors.email.message}</p>}
        </div>
        <div>
          <label htmlFor="password" className="block text-sm font-medium text-slate-700">Password</label>
          <input id="password" type="password" autoComplete="new-password" {...register("password")}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          {errors.password && <p className="mt-1 text-xs text-red-600">{errors.password.message}</p>}
        </div>
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-navy-900 py-2.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
        >
          {isSubmitting ? "Creating account…" : "Create account"}
        </button>
        <p className="text-center text-sm text-slate-600">
          Already have an account? <Link to="/login" className="font-medium text-teal-700 hover:underline">Sign in</Link>
        </p>
      </form>
    </div>
  );
}
