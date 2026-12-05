import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./components/RequireAuth";
import { PlayerProvider } from "./state/player";
import Login from "./pages/Login";
import Workspace from "./pages/Workspace";
import Recent from "./pages/Recent";
import SearchResults from "./pages/SearchResults";
import Trash from "./pages/Trash";

export default function App() {
  return (
    <BrowserRouter>
      <PlayerProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<RequireAuth />}>
            <Route path="/" element={<Workspace />} />
            <Route path="/project/:projectId" element={<Workspace />} />
            <Route path="/folder/:folderId" element={<Workspace />} />
            <Route path="/recent" element={<Recent />} />
            <Route path="/search" element={<SearchResults />} />
            <Route path="/trash" element={<Trash />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </PlayerProvider>
    </BrowserRouter>
  );
}
