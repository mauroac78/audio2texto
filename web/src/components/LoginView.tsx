import React, { useState } from "react";
import { ApiClientError, Audio2TextClient } from "../api/client";

interface LoginViewProps {
  onLogin: (apiKey: string, label: string) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLogin }) => {
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError("Ingresá tu API Key para continuar.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const client = new Audio2TextClient(trimmed);
      const res = await client.verifyAuth();
      onLogin(trimmed, res.label);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.status === 401 ? "API Key inválida o revocada." : err.message);
      } else {
        setError("No se pudo conectar con el servidor Audio2text.");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-white">Audio2text</h1>
          <p className="mt-1 text-sm text-slate-400">
            Transcripción local privada de audio y video.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="api-key-input" className="block text-sm font-medium text-slate-300">
              Clave de acceso (X-API-Key)
            </label>
            <input
              id="api-key-input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="a2t_..."
              autoComplete="current-password"
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-sm text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
          >
            {loading ? "Verificando..." : "Ingresar"}
          </button>
        </form>

        <p className="mt-5 text-xs text-slate-500">
          Generá claves desde la CLI con:{" "}
          <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
            python -m app.cli keys create --label web-local
          </code>
        </p>
      </div>
    </div>
  );
};
