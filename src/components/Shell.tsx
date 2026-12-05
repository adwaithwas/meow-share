import { useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import {
  Clock,
  HardDrive,
  Home,
  LogOut,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { authClient } from "../lib/auth";
import { api } from "../lib/api";
import type { ProjectDTO, StorageStats } from "../lib/types";
import { formatBytes } from "../lib/format";
import { PlayerBar } from "./PlayerBar";
import { UploadsProvider, UploadDock } from "./Uploads";

function SidebarLink({
  to,
  icon,
  label,
}: {
  to: string;
  icon: ReactNode;
  label: string;
}) {
  return (
    <NavLink
      to={to}
      end={to === "/"}
      className={({ isActive }) =>
        `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
          isActive
            ? "bg-zinc-800/80 text-zinc-50"
            : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        }`
      }
    >
      {icon}
      {label}
    </NavLink>
  );
}

function StorageMeter({ stats }: { stats: StorageStats | null }) {
  if (!stats) return null;
  const ratio = stats.ceilingBytes
    ? Math.min(1, stats.countedBytes / stats.ceilingBytes)
    : 0;
  const warn = ratio >= stats.warnRatio;
  return (
    <div className="border-t border-zinc-800/80 px-4 py-3">
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="flex items-center gap-1.5 text-zinc-500">
          <HardDrive className="size-3.5" />
          Storage
        </span>
        <span className={warn ? "text-amber-400" : "text-zinc-500"}>
          {formatBytes(stats.countedBytes)} / {formatBytes(stats.ceilingBytes)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
        <div
          className={`h-full rounded-full transition-all ${
            warn ? "bg-amber-500" : "bg-violet-500"
          }`}
          style={{ width: `${Math.max(2, ratio * 100)}%` }}
        />
      </div>
      {warn && (
        <p className="mt-1.5 text-xs text-amber-400/90">
          Storage is getting full — empty the trash to free space.
        </p>
      )}
    </div>
  );
}

export function Shell() {
  const location = useLocation();
  const navigate = useNavigate();
  const session = authClient.useSession();
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [stats, setStats] = useState<StorageStats | null>(null);

  // Refresh sidebar data whenever the route changes (cheap, single-user app).
  useEffect(() => {
    let alive = true;
    api
      .listProjects()
      .then((r) => alive && setProjects(r.projects))
      .catch(() => alive && setProjects([]));
    api
      .storage()
      .then((s) => alive && setStats(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [location.pathname, location.search]);

  async function newProject() {
    const name = window.prompt("Project name");
    if (!name?.trim()) return;
    try {
      const { project } = await api.createProject(name.trim());
      navigate(`/project/${project.id}`);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Could not create project.");
    }
  }

  async function signOut() {
    try {
      await authClient.signOut();
    } finally {
      navigate("/login", { replace: true });
    }
  }

  return (
    <UploadsProvider>
      <div className="flex h-screen flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1">
          {/* Sidebar */}
          <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950">
            <div className="flex items-center gap-2 px-4 py-4">
              <span className="flex size-8 items-center justify-center rounded-lg bg-violet-600 text-sm font-bold text-white">
                M
              </span>
              <span className="text-sm font-semibold tracking-tight">
                Meow Share
              </span>
            </div>

            <nav className="flex flex-col gap-0.5 px-2">
              <SidebarLink to="/" icon={<Home className="size-4" />} label="Home" />
              <SidebarLink
                to="/recent"
                icon={<Clock className="size-4" />}
                label="Recent"
              />
              <SidebarLink
                to="/trash"
                icon={<Trash2 className="size-4" />}
                label="Trash"
              />
            </nav>

            <div className="mt-5 flex items-center justify-between px-4 pb-1">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-600">
                Projects
              </span>
              <button
                onClick={newProject}
                title="New project"
                className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
              >
                <Plus className="size-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {projects.length === 0 && (
                <p className="px-3 py-1.5 text-xs text-zinc-600">
                  No projects yet.
                </p>
              )}
              {projects.map((p) => (
                <NavLink
                  key={p.id}
                  to={`/project/${p.id}`}
                  className={({ isActive }) =>
                    `block truncate rounded-lg px-3 py-1.5 text-sm transition-colors ${
                      isActive
                        ? "bg-zinc-800/80 text-zinc-50"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                    }`
                  }
                  title={p.name}
                >
                  {p.name}
                </NavLink>
              ))}
            </div>

            <StorageMeter stats={stats} />

            <div className="flex items-center justify-between border-t border-zinc-800/80 px-4 py-3">
              <span
                className="truncate text-xs text-zinc-500"
                title={session.data?.user.username ?? session.data?.user.name ?? ""}
              >
                {session.data?.user.username ?? session.data?.user.name ?? ""}
              </span>
              <button
                onClick={signOut}
                title="Sign out"
                className="rounded p-1.5 text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
              >
                <LogOut className="size-4" />
              </button>
            </div>
          </aside>

          {/* Main column */}
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-14 shrink-0 items-center gap-4 border-b border-zinc-800/80 px-6">
              <form
                className="w-full max-w-md"
                onSubmit={(e) => {
                  e.preventDefault();
                  const q = new FormData(e.currentTarget)
                    .get("q")
                    ?.toString()
                    .trim();
                  navigate(q ? `/search?q=${encodeURIComponent(q)}` : "/");
                }}
              >
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    name="q"
                    defaultValue={
                      location.pathname === "/search"
                        ? new URLSearchParams(location.search).get("q") ?? ""
                        : ""
                    }
                    placeholder="Search files and folders…"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900/70 py-1.5 pl-9 pr-3 text-sm text-zinc-200 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
                  />
                </div>
              </form>
            </header>

            <main className="min-h-0 flex-1 overflow-y-auto px-6 py-6 pb-40">
              <Outlet />
            </main>
          </div>
        </div>

        <PlayerBar />
        <UploadDock />
      </div>
    </UploadsProvider>
  );
}
