import { Link } from "react-router-dom";

export function UnauthorizedPage() {
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center space-y-4">
      <h1 className="text-2xl font-bold text-navy-900">Access restricted</h1>
      <p className="text-sm text-slate-600">Your account does not have permission to open this workspace.</p>
      <Link to="/app" className="inline-block rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
        Return to services
      </Link>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center space-y-4">
      <h1 className="text-2xl font-bold text-navy-900">Page not found</h1>
      <p className="text-sm text-slate-600">The link may be outdated or the page does not exist.</p>
      <Link to="/" className="inline-block rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white">
        Go home
      </Link>
    </div>
  );
}
