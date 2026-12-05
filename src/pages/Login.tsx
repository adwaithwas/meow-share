import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { authClient } from "../lib/auth";

export default function Login() {
  const navigate = useNavigate();
  const session = authClient.useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session.data?.user) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { error: err } = await authClient.signIn.username({
        username: username.trim(),
        password,
      });
      if (err) {
        setError(err.message ?? "Sign in failed.");
        return;
      }
      navigate("/", { replace: true });
    } catch {
      setError("Network error — is the server running?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-violet-600 text-lg font-bold text-white">
            M
          </span>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Meow Share</h1>
            <p className="text-xs text-zinc-500">Your personal music workspace</p>
          </div>
        </div>

        <form
          onSubmit={onSubmit}
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6"
        >
          <div>
            <label htmlFor="username" className="mb-1.5 block text-xs font-medium text-zinc-400">
              Username
            </label>
            <input
              id="username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
              placeholder="owner"
            />
          </div>
          <div>
            <label htmlFor="password" className="mb-1.5 block text-xs font-medium text-zinc-400">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
              placeholder="••••••••••"
            />
          </div>

          {error && (
            <p className="animate-fade-in rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-400">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>

          <p className="text-center text-[11px] leading-relaxed text-zinc-600">
            Registration is closed. The owner account is provisioned once via{" "}
            <code className="text-zinc-500">npm run seed:owner</code>.
          </p>
        </form>
      </div>
    </div>
  );
}
