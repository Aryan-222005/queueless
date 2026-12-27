import { Link } from "react-router-dom";

export function HowItWorksPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 space-y-10">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">How QueueLess calculates when to leave</h1>
        <p className="mt-2 text-sm text-slate-600 leading-relaxed">
          QueueLess uses deterministic queue engineering and open-source routing — no black-box predictions, and all times are clearly marked as estimates.
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-base font-semibold text-navy-900">1. Waiting-time estimation</h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          Each open counter tracks its remaining in-progress service time. Customers ahead of you are assigned across open counters using recent average service durations (or the department&apos;s configured default when fewer than 5 recent completions exist). If a queue is paused or no counters are open, QueueLess shows that estimates are unavailable rather than displaying a misleading zero.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-base font-semibold text-navy-900">2. Smart Arrival Assistant formula</h2>
        <div className="rounded-lg bg-slate-50 p-4 font-mono text-xs text-slate-800 space-y-1">
          <p>Expected turn  = Now + Estimated queue wait</p>
          <p>Report by      = Expected turn − Check-in buffer (default 5 min)</p>
          <p>Leave by       = Report by − Estimated travel duration</p>
          <p>Time buffer    = Queue wait − Travel duration − Check-in buffer</p>
        </div>
        <ul className="space-y-2 text-sm text-slate-600 list-disc pl-5">
          <li><strong>On schedule</strong>: at least 5 minutes of buffer remaining before you need to leave.</li>
          <li><strong>Leave now</strong>: 0 to 5 minutes of buffer left — head out now to keep your check-in window.</li>
          <li><strong>At risk</strong>: you may arrive after the reporting time, though before your expected turn.</li>
          <li><strong>Likely late</strong>: your arrival time is at or after your expected turn. Request extra time or contact the desk.</li>
        </ul>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-base font-semibold text-navy-900">3. Location privacy &amp; routing fallback</h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          Location access is optional and only requested when you ask for nearby discovery or route estimates. Coordinates are never stored as location history or shown to staff. If routing is unavailable or you decline GPS access, you can pick a starting point on the map or enter your travel time manually.
        </p>
      </section>

      <div>
        <Link to="/app" className="inline-flex items-center rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800">
          Browse registered services →
        </Link>
      </div>
    </div>
  );
}
