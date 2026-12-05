import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth.tsx";

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  return (
    <div className="login-box panel">
      <h3>Anmelden</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          login(name, password)
            .then(() => navigate("/"))
            .catch((err: Error) => setError(err.message));
        }}
      >
        <input
          placeholder="Benutzer"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <input
          placeholder="Passwort"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <div className="findings">
            <span className="error">{error}</span>
          </div>
        )}
        <button className="primary" type="submit">
          Anmelden
        </button>
      </form>
    </div>
  );
}
