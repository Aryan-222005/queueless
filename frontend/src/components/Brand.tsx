import { Briefcase, Building2, GraduationCap, Landmark, Stethoscope, Store, Wrench, Zap } from "lucide-react";

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg className="h-7 w-7 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="#0F172A" />
        <circle cx="30" cy="30" r="15" stroke="#14B8A6" strokeWidth="5" />
        <path d="M40 40L50 50" stroke="#14B8A6" strokeWidth="5" strokeLinecap="round" />
        <path d="M30 22V30L35 33" stroke="#FFFFFF" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {!compact && (
        <span className="hidden sm:inline text-[17px] font-semibold tracking-tight text-navy-900">
          Queue<span className="text-teal-700">Less</span>
        </span>
      )}
    </span>
  );
}

export function IndustryIcon({ type, className = "h-4 w-4" }: { type: string; className?: string }) {
  switch (type) {
    case "HEALTHCARE":
    case "HOSPITAL":
      return <Stethoscope className={className} aria-hidden="true" />;
    case "BANK":
      return <Landmark className={className} aria-hidden="true" />;
    case "GOVERNMENT":
      return <Building2 className={className} aria-hidden="true" />;
    case "UTILITIES":
      return <Zap className={className} aria-hidden="true" />;
    case "EDUCATION":
    case "UNIVERSITY":
      return <GraduationCap className={className} aria-hidden="true" />;
    case "SERVICE_CENTRE":
      return <Wrench className={className} aria-hidden="true" />;
    case "OFFICE":
      return <Briefcase className={className} aria-hidden="true" />;
    default:
      return <Store className={className} aria-hidden="true" />;
  }
}
