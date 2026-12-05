import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { api } from "../lib/api";
import type { FileDTO } from "../lib/types";
import { EmptyState, FileRow, SectionTitle } from "../components/rows";

export default function Recent() {
  const [files, setFiles] = useState<FileDTO[]>([]);
  const [locations, setLocations] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  function reload() {
    api
      .recent()
      .then((r) => {
        setFiles(r.files);
        setLocations(r.locations);
        setError(null);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Failed to load."),
      )
      .finally(() => setLoaded(true));
  }

  useEffect(() => {
    reload();
    const onChange = () => reload();
    window.addEventListener("meow:workspace-changed", onChange);
    return () => window.removeEventListener("meow:workspace-changed", onChange);
  }, []);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 text-xl font-semibold tracking-tight text-zinc-100">
        Recent
      </h1>
      {error && (
        <p className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}
      {loaded && files.length === 0 && !error && (
        <EmptyState
          icon={<Clock className="size-8" />}
          title="No files yet"
          hint="Files you upload or edit will show up here."
        />
      )}
      {files.length > 0 && (
        <>
          <SectionTitle>Recently updated</SectionTitle>
          <div className="space-y-0.5">
            {files.map((file, i) => (
              <FileRow
                key={file.id}
                file={file}
                files={files}
                index={i}
                subtitle={locations[file.id]}
                onChanged={reload}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
