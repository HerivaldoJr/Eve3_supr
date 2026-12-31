import { useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, LoaderCircle, Lock, ShieldCheck } from "lucide-react";

const SESSION_KEY = "pokefichario.auth.unlocked.v1";

const ACCESS_HASH = (import.meta.env.VITE_ACCESS_HASH as string | undefined)?.trim().toLowerCase() ?? "";
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim().replace(/\/$/, "") ?? "";
const SUPABASE_ANON = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? "";

export const HAS_AUTH_GATE = Boolean(ACCESS_HASH || (SUPABASE_URL && SUPABASE_ANON));

async function sha256Hex(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function lockSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
    window.location.reload();
  } catch {
    // ignore storage failures
  }
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const useSupabase = Boolean(SUPABASE_URL && SUPABASE_ANON);

  const [unlocked, setUnlocked] = useState<boolean>(() => {
    if (!HAS_AUTH_GATE) return true;
    try {
      return sessionStorage.getItem(SESSION_KEY) === "1";
    } catch {
      return false;
    }
  });

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  if (unlocked || !HAS_AUTH_GATE) {
    return <>{children}</>;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (useSupabase) {
        const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: SUPABASE_ANON,
          },
          body: JSON.stringify({ email: email.trim(), password }),
        });
        if (!res.ok) {
          throw new Error("E-mail ou senha inválidos no Supabase.");
        }
        sessionStorage.setItem(SESSION_KEY, "1");
        setUnlocked(true);
        return;
      }

      const hash = await sha256Hex(password);
      if (hash !== ACCESS_HASH) {
        throw new Error("Senha incorreta.");
      }
      sessionStorage.setItem(SESSION_KEY, "1");
      setUnlocked(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível validar o acesso.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-gate-screen">
      <form className="auth-gate-card" onSubmit={(e) => void handleSubmit(e)}>
        <div className="auth-gate-icon">
          <Lock size={24} />
        </div>
        <span className="eyebrow">
          <ShieldCheck size={13} /> {useSupabase ? "LOGIN SUPABASE AUTH" : "ACESSO PROTEGIDO (SHA-256)"}
        </span>
        <h1>PokéFichário Pro</h1>
        <p>
          {useSupabase
            ? "Entre com sua conta cadastrada para liberar seu fichário e scanner."
            : "Digite a senha configurada para liberar o fichário neste navegador."}
        </p>

        {useSupabase && (
          <label className="field-label">
            <span>E-mail</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="voce@exemplo.com"
            />
          </label>
        )}

        <label className="field-label">
          <span>Senha</span>
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Digite sua senha..."
          />
        </label>

        {error && <p className="inline-error">{error}</p>}

        <button type="submit" className="button-primary" disabled={loading || !password}>
          {loading ? <LoaderCircle size={17} className="spin" /> : <KeyRound size={17} />}
          {loading ? "Validando…" : "Entrar no Fichário"}
        </button>
      </form>
    </div>
  );
}
