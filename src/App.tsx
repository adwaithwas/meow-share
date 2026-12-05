import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./components/RequireAuth";
import { PlayerProvider } from "./state/player";
import Login from "./pages/Login";
import SharePage from "./pages/Share";
import Workspace from "./pages/Workspace";
import Recent from "./pages/Recent";
import SearchResults from "./pages/SearchResults";
import Trash from "./pages/Trash";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public share page — registered before the wildcard and outside
            RequireAuth so anonymous visitors reach it without a session.
            It gets no owner navigation and no owner player state. */}
        <Route path="/s/:token" element={<SharePage />} />
        <Route path="/login" element={<Login />} />
        {/* Owner workspace — session required; player state is scoped here
            so the public share queue can never mix with it. */}
        <Route
          element={
            <PlayerProvider>
              <RequireAuth />
            </PlayerProvider>
          }
        >
          <Route path="/" element={<Workspace />} />
          <Route path="/project/:projectId" element={<Workspace />} />
          <Route path="/folder/:folderId" element={<Workspace />} />
          <Route path="/recent" element={<Recent />} />
          <Route path="/search" element={<SearchResults />} />
          <Route path="/trash" element={<Trash />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
