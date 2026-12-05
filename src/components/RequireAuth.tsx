import { type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { authClient } from "../lib/auth";
import { Shell } from "./Shell";

export function RequireAuth({ children }: { children?: ReactNode }) {
  const { data, isPending } = authClient.useSession();
  const location = useLocation();

  if (isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950">
        <div className="flex items-center gap-3 text-zinc-400">
          <span className="size-5 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-500" />
          Loading…
        </div>
      </div>
    );
  }
  if (!data?.user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (children) return <>{children}</>;
  return <Shell />;
}
