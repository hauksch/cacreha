import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { useAuth } from "./auth.tsx";
import { ToastHost } from "./components/Toast.tsx";
import { AdminPage } from "./pages/AdminPage.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { ReportingPage } from "./pages/ReportingPage.tsx";
import { WorklistPage } from "./pages/Worklist.tsx";
import { useTheme } from "./theme.ts";

export function App() {
  const { user, loading, demo, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();

  if (loading) return <div className="center">lädt…</div>;
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <strong>casecreationharness</strong>
        <button
          type="button"
          className="icon"
          onClick={toggle}
          title={theme === "dark" ? "Helles Design" : "Dunkles Design"}
        >
          {theme === "dark" ? "☀" : "☾"}
        </button>
        {demo && (
          <span className="badge" style={{ color: "var(--danger)" }}>
            DEMO — Daten werden bei Neustart zurückgesetzt
          </span>
        )}
        <span className="spacer" />
        <span className="muted">
          {user.name} · {user.role}
        </span>
        {user.role !== "system" && (
          <button type="button" onClick={() => navigate("/")}>
            Vorgänge
          </button>
        )}
        {(user.role === "admin" || user.role === "teamleader") && (
          <>
            <button type="button" onClick={() => navigate("/reporting")}>
              Auswertung
            </button>
            <button type="button" onClick={() => navigate("/admin")}>
              Verwaltung
            </button>
          </>
        )}
        <button type="button" onClick={() => void logout().then(() => navigate("/login"))}>
          Abmelden
        </button>
      </header>
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/" element={<WorklistPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/reporting" element={<ReportingPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ToastHost />
    </div>
  );
}
