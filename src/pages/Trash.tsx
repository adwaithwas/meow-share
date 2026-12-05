import { useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import type { TrashResponse } from "../lib/types";
import { formatBytes, formatDate } from "../lib/format";
import { EmptyState, SectionTitle } from "../components/rows";

type Entry = {
  kind: "file" | "folder" | "project";
  id: string;
  name: string;
  detail: string;
  deletedAt: number | null;
};

function toEntries(data: TrashResponse): Entry[] {
  const entries: Entry[] = [];
  for (const p of data.projects) {
    entries.push({
      kind: "project",
      id: p.id,
      name: p.name,
      detail: `${p.fileCount ?? 0} files`,
      deletedAt: p.deletedAt,
    });
  }
  for (const f of data.folders) {
    entries.push({
      kind: "folder",
      id: f.id,
      name: f.name,
      detail: "folder",
      deletedAt: f.deletedAt,
    });
  }
  for (const f of data.files) {
    entries.push({
      kind: "file",
      id: f.id,
      name: f.name,
      detail: `${formatBytes(f.size)} · ${formatDate(f.updatedAt)}`,
      deletedAt: f.deletedAt,
    });
  }
  return entries.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}

export default function Trash() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  function reload() {
    api
      .trash()
      .then((r) => {
        setEntries(toEntries(r));
        setError(null);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Failed to load."),
      )
      .finally(() => setLoaded(true));
  }

  useEffect(() => {
    reload();
  }, []);

  async function restore(entry: Entry) {
    try {
      await api.restore(entry.kind, entry.id);
      reload();
      window.dispatchEvent(new CustomEvent("meow:workspace-changed"));
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Restore failed.");
    }
  }

  async function purge(entry: Entry) {
    if (
      !window.confirm(
        `Permanently delete "${entry.name}"? The files cannot be recovered.`,
      )
    )
      return;
    try {
      await api.purge(entry.kind, entry.id);
      reload();
      window.dispatchEvent(new CustomEvent("meow:workspace-changed"));
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-1 text-xl font-semibold tracking-tight text-zinc-100">
        Trash
      </h1>
      <p className="mb-5 text-sm text-zinc-500">
        Items stay here until you restore or permanently delete them. Trashed
        files still count toward storage.
      </p>

      {error && (
        <p className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {loaded && entries.length === 0 && !error && (
        <EmptyState
          icon={<Trash2 className="size-8" />}
          title="Trash is empty"
        />
      )}

      {entries.length > 0 && (
        <>
          <SectionTitle>{entries.length} item{entries.length === 1 ? "" : "s"}</SectionTitle>
          <ul className="divide-y divide-zinc-900 overflow-hidden rounded-xl border border-zinc-800/80">
            {entries.map((entry) => (
              <li
                key={`${entry.kind}:${entry.id}`}
                className="flex items-center gap-3 bg-zinc-900/40 px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-zinc-200">
                    {entry.name}
                  </span>
                  <span className="block truncate text-xs text-zinc-500">
                    {entry.kind} · {entry.detail}
                    {entry.deletedAt
                      ? ` · trashed ${formatDate(entry.deletedAt)}`
                      : ""}
                  </span>
                </span>
                <button
                  onClick={() => restore(entry)}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
                >
                  <RotateCcw className="size-3.5" />
                  Restore
                </button>
                <button
                  onClick={() => purge(entry)}
                  className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-500 transition-colors hover:bg-red-950/60 hover:text-red-400"
                >
                  Delete forever
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
