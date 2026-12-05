import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Search } from "lucide-react";
import { api } from "../lib/api";
import type { FileDTO, FolderDTO } from "../lib/types";
import { EmptyState, FileRow, FolderRow, SectionTitle } from "../components/rows";

export default function SearchResults() {
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const [folders, setFolders] = useState<FolderDTO[]>([]);
  const [files, setFiles] = useState<FileDTO[]>([]);
  const [locations, setLocations] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const reload = () => {
    if (!q.trim()) {
      setFolders([]);
      setFiles([]);
      setLoaded(true);
      return;
    }
    setLoaded(false);
    api
      .search(q)
      .then((r) => {
        setFolders(r.folders);
        setFiles(r.files);
        setLocations(r.locations);
        setError(null);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Search failed."),
      )
      .finally(() => setLoaded(true));
  };

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const nothing = loaded && folders.length === 0 && files.length === 0;

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-1 text-xl font-semibold tracking-tight text-zinc-100">
        Search
      </h1>
      <p className="mb-5 text-sm text-zinc-500">
        {q ? (
          <>
            Results for <span className="text-zinc-300">“{q}”</span>
          </>
        ) : (
          "Type a query in the box above."
        )}
      </p>

      {error && (
        <p className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {nothing && (
        <EmptyState
          icon={<Search className="size-8" />}
          title={q ? "No matches" : "Nothing to search"}
          hint={
            q
              ? "Try a different file or folder name."
              : "Enter a search term above."
          }
        />
      )}

      {folders.length > 0 && (
        <>
          <SectionTitle>Folders</SectionTitle>
          <div className="space-y-0.5">
            {folders.map((folder) => (
              <FolderRow key={folder.id} folder={folder} onChanged={reload} />
            ))}
          </div>
        </>
      )}

      {files.length > 0 && (
        <>
          <SectionTitle>Files</SectionTitle>
          <div className="space-y-0.5">
            {files.map((file, i) => (
              <FileRow
                key={file.id}
                file={file}
                files={files}
                index={i}
                subtitle={locations[`file:${file.id}`] ?? file.name}
                onChanged={reload}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
