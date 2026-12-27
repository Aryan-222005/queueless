import { Link } from "react-router-dom";
import { ArrowRight, Building2, Clock, GraduationCap, Landmark, MapPin, ShieldCheck, Stethoscope } from "lucide-react";
import { useAuthStore } from "../stores/auth";

export function LandingPage() {
  const user = useAuthStore((s) => s.user);

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 md:py-20 space-y-20">
      {/* Hero */}
      <section className="grid gap-10 lg:grid-cols-12 lg:items-center">
        <div className="lg:col-span-7 space-y-6">
          <p className="inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-medium text-teal-800">
            Location-aware virtual queues
          </p>
          <h1 className="text-3xl sm:text-4xl lg:text-[42px] font-bold tracking-tight text-navy-900 leading-[1.15]">
            Know when to leave, not just when it&apos;s your turn.
          </h1>
          <p className="text-base sm:text-lg text-slate-600 max-w-xl leading-relaxed">
            Join queues remotely at registered hospitals, banks, universities, and citizen centres. QueueLess pairs your live queue wait with travel time so you arrive right on schedule.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to={user ? "/app" : "/app"}
              className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-navy-800"
            >
              Find a service <ArrowRight className="h-4 w-4" />
            </Link>
            {!user && (
              <>
                <Link
                  to="/register"
                  className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-navy-900 hover:bg-slate-50"
                >
                  Get started
                </Link>
                <Link
                  to="/login"
                  className="px-3 py-2.5 text-sm font-medium text-slate-600 hover:text-navy-900"
                >
                  Sign in
                </Link>
              </>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Join remotely. Track your turn. Arrive on time.
          </p>
        </div>

        {/* Realistic product preview (mirrors actual Active Token screen hierarchy) */}
        <div className="lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Example active token</p>
                <p className="mt-1 text-3xl font-bold tracking-tight text-navy-900">OPD-024</p>
                <p className="text-sm text-slate-600">General Consultation · St. Jude Hospital</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800">
                Live
              </span>
            </div>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-lg bg-slate-50 p-2.5">
                <p className="text-xs text-slate-500">Ahead</p>
                <p className="mt-0.5 text-lg font-semibold text-navy-900">5</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <p className="text-xs text-slate-500">Est. wait</p>
                <p className="mt-0.5 text-lg font-semibold text-navy-900">20 min</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <p className="text-xs text-slate-500">Travel</p>
                <p className="mt-0.5 text-lg font-semibold text-navy-900">15 min</p>
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
              <p className="font-semibold">Leave now — report by 10:15 AM</p>
              <p className="text-xs text-amber-800 mt-0.5">Expected turn 10:20 AM · 5 min check-in buffer preserved.</p>
            </div>
          </div>
        </div>
      </section>

      {/* How it works — 3 clear steps */}
      <section className="border-t border-slate-200 pt-14 space-y-8">
        <div className="max-w-2xl">
          <h2 className="text-xl font-semibold text-navy-900">Built to stop wasted waiting room time</h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Traditional queue systems only show a token number. QueueLess coordinates your departure with live queue velocity.
          </p>
        </div>
        <div className="grid gap-6 md:grid-cols-3">
          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-navy-900">
              <Clock className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-navy-900">1. Book in three interactions</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Filter by category, pick a service inline, and press Get Token. No multi-page checkout or redundant confirmations.
            </p>
          </div>
          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
              <MapPin className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-navy-900">2. Smart Arrival Assistant</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Combines your live estimated wait, route duration, and check-in buffer to tell you when to leave — and warns if you may be late.
            </p>
          </div>
          <div className="space-y-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-navy-900">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-navy-900">3. Operational control for desks</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Staff manage counters, check-ins, grace periods, and running-late requests in real time while admins monitor live metrics.
            </p>
          </div>
        </div>
      </section>

      {/* Supported organizations */}
      <section className="border-t border-slate-200 pt-14 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold text-navy-900">One platform, adapted to each venue</h2>
            <p className="mt-1 text-sm text-slate-600">
              Terminology, fields, and queue policies adapt automatically to each organization type.
            </p>
          </div>
          <Link to="/how-it-works" className="text-sm font-medium text-teal-700 hover:text-teal-800">
            Learn how arrival timing works →
          </Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: Stethoscope, title: "Hospitals & clinics", desc: "General OPD, diagnostics, and pharmacy desks with clinician-managed priority." },
            { icon: Landmark, title: "Banks", desc: "Cash counters, KYC updates, and loan enquiries with document checklists." },
            { icon: GraduationCap, title: "Universities", desc: "Accounts, registrar, examination cell, and library helpdesks." },
            { icon: Building2, title: "Government & offices", desc: "Document verification, certificate collection, and visitor reception." },
          ].map(({ icon: Icon, title, desc }) => (
            <div key={title} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <Icon className="h-5 w-5 text-teal-700" />
              <h3 className="text-sm font-semibold text-navy-900">{title}</h3>
              <p className="text-xs text-slate-600 leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
