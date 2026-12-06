import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import { useAuth } from "../auth.tsx";

interface DemoAccount {
  name: string;
  role: string;
  password: string;
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[] | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    api
      .demoInfo()
      .then((info) => setDemoAccounts(info.demo && info.accounts ? info.accounts : null))
      .catch(() => setDemoAccounts(null));
  }, []);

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
          ref={nameRef}
          placeholder="Benutzer"
          value={name}
          onChange={(e) => setName(e.target.value)}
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
      {demoAccounts && (
        <div className="panel" style={{ marginTop: 12, marginBottom: 0 }}>
          <strong>Demo-Zugänge</strong> <span className="badge">DEMO</span>
          <table className="list">
            <tbody>
              {demoAccounts.map((a) => (
                <tr key={a.name}>
                  <td>
                    <button
                      type="button"
                      onClick={() => {
                        setName(a.name);
                        setPassword(a.password);
                      }}
                    >
                      {a.name}
                    </button>
                  </td>
                  <td className="kv">{a.role}</td>
                  <td className="kv">{a.password}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
