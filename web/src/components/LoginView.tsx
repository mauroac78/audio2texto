import React, { useState } from "react";
import { ApiClientError, Audio2TextClient } from "../api/client";
import { ThemeMode } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";
import { IconMoon, IconSun } from "./icons";

interface LoginViewProps {
  onLogin: (apiKey: string, label: string) => void;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLogin, theme = "light", onToggleTheme }) => {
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
    <div className="relative flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      {onToggleTheme && (
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === "light" ? "Modo oscuro" : "Modo claro"}
          aria-label={theme === "light" ? "Activar modo oscuro" : "Activar modo claro"}
          className="absolute right-5 top-5 rounded-lg border border-slate-200 bg-white p-2 text-slate-600 shadow-sm transition hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white"
        >
          {theme === "light" ? <IconMoon /> : <IconSun />}
        </button>
      )}

      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-6">
          <BrandLogo size="lg" />
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
            Transcripción local privada de audio y video.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="api-key-input"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Clave de acceso (X-API-Key)
            </label>
            <input
              id="api-key-input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="a2t_..."
              autoComplete="current-password"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-indigo-600 dark:hover:bg-indigo-500"
          >
            {loading ? "Verificando..." : "Ingresar"}
          </button>
        </form>

        <p className="mt-5 text-xs text-slate-500">
          Generá claves desde la CLI con:{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            python -m app.cli keys create --label web-local
          </code>
        </p>
      </div>
    </div>
  );
};
