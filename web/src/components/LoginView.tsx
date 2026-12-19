import React, { useRef, useState } from "react";
import { Audio2TextClient, Deployment } from "../api/client";
import { API_KEY_PREFIX, loginErrorMessage, normalizeApiKey } from "../lib/apiKey";
import { ThemeMode } from "../lib/theme";
import { AboutDialog } from "./AboutDialog";
import { BrandLogo } from "./BrandLogo";
import { IconAlert, IconEye, IconEyeOff, IconInfo, IconMoon, IconShield, IconSun } from "./icons";

interface LoginViewProps {
  onLogin: (apiKey: string, label: string, remember: boolean) => void;
  /** Where audios are processed; null while the server has not said (nothing is promised then). */
  deployment?: Deployment | null;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
}

const ringBase = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2";
// The ring offset takes the colour of the surface the control sits on.
const focusRing = `${ringBase} focus-visible:ring-offset-white dark:focus-visible:ring-offset-ink-900`;
const focusRingOnPage = `${ringBase} focus-visible:ring-offset-ink-50 dark:focus-visible:ring-offset-ink-950`;

/** What the sign-in screen promises about the recordings, by where the server runs. */
export function privacyNotice(deployment: Deployment): string {
  return deployment === "modal"
    ? "Tus grabaciones se procesan en servidores de Modal, en Estados Unidos. Quien administra Audio2text puede ver todos los trabajos."
    : "Tus grabaciones se procesan en este servidor: el audio no se manda a servicios en la nube.";
}

export const LoginView: React.FC<LoginViewProps> = ({
  onLogin,
  deployment = "local",
  theme = "light",
  onToggleTheme,
}) => {
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [remember, setRemember] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const host = window.location.host;

  const fail = (message: string) => {
    setError(message);
    inputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = normalizeApiKey(apiKey);
    if (!key) {
      fail("Pegá tu clave de acceso para continuar.");
      return;
    }
    if (key !== apiKey) setApiKey(key);
    setLoading(true);
    setError(null);
    try {
      const res = await new Audio2TextClient(key).verifyAuth();
      onLogin(key, res.label, remember);
    } catch (err) {
      fail(loginErrorMessage(err, key));
    } finally {
      setLoading(false);
    }
  };

  const describedBy = error ? "api-key-error" : "api-key-hint";

  return (
    <div className="relative flex min-h-screen flex-col items-center bg-ink-50 px-4 pb-12 pt-[12vh] dark:bg-ink-950">
      <main className="w-full max-w-md">
        <div className="rounded-2xl border border-ink-200 bg-white p-6 shadow-xl shadow-ink-900/5 sm:p-8 dark:border-ink-800 dark:bg-ink-900 dark:shadow-black/30">
          <h1 className="flex justify-center">
            <BrandLogo wordmark size="lg" />
          </h1>
          {/* Reserved height, so the form does not jump when the server answers */}
          <p
            data-privacy-notice
            className="mt-5 flex min-h-10 gap-2.5 text-sm font-medium leading-snug text-ink-800 dark:text-ink-200"
          >
            {deployment && (
              <>
                {deployment === "modal" ? (
                  <IconInfo className="mt-px h-5 w-5 shrink-0 text-brand-600 dark:text-brand-400" />
                ) : (
                  <IconShield className="mt-px h-5 w-5 shrink-0 text-brand-600 dark:text-brand-400" />
                )}
                {privacyNotice(deployment)}
              </>
            )}
          </p>

          <form onSubmit={handleSubmit} noValidate className="mt-7">
            {/* Gives password managers a name for this instance, so keys for different servers stay apart. */}
            <input
              type="text"
              name="username"
              autoComplete="username"
              value={`Audio2text ${host}`}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
            />
            <label htmlFor="api-key-input" className="block text-sm font-medium text-ink-800 dark:text-ink-200">
              Clave de acceso
            </label>
            <div className="relative mt-1.5">
              <input
                ref={inputRef}
                id="api-key-input"
                name="api-key"
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={`${API_KEY_PREFIX}…`}
                autoComplete="current-password"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
                className={`w-full rounded-lg border bg-white py-2.5 pl-3.5 pr-12 font-mono text-base text-ink-900 placeholder-ink-500 transition-colors focus:outline-none focus:ring-2 sm:text-sm dark:bg-ink-950 dark:text-ink-100 dark:placeholder-ink-400 ${
                  error
                    ? "border-rose-600 focus:border-rose-600 focus:ring-rose-500/30 dark:border-rose-400 dark:focus:border-rose-400"
                    : "border-ink-500 focus:border-brand-600 focus:ring-brand-500 dark:border-ink-500 dark:focus:border-brand-400"
                }`}
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-pressed={showKey}
                aria-controls="api-key-input"
                aria-label="Mostrar la clave"
                title={showKey ? "Ocultar la clave" : "Mostrar la clave"}
                className={`absolute inset-y-1 right-1 flex w-10 items-center justify-center rounded-md text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-white ${focusRing}`}
              >
                {showKey ? <IconEyeOff className="h-5 w-5" /> : <IconEye className="h-5 w-5" />}
              </button>
            </div>

            <div className="mt-2 min-h-5">
              {error ? (
                <p id="api-key-error" role="alert" className="flex gap-1.5 text-sm leading-5 text-rose-700 dark:text-rose-300">
                  <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </p>
              ) : (
                <p id="api-key-hint" className="text-xs leading-5 text-ink-600 dark:text-ink-400">
                  Empieza con <span className="font-mono">{API_KEY_PREFIX}</span>. Pegala completa, tal como te la pasaron.
                </p>
              )}
            </div>

            <div className="mt-5 flex items-start gap-3">
              <input
                id="remember-key"
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                aria-describedby="remember-key-hint"
                className={`mt-0.5 h-4 w-4 shrink-0 rounded border-ink-500 accent-brand-600 ${focusRing}`}
              />
              <div className="text-sm leading-5">
                <label htmlFor="remember-key" className="font-medium text-ink-800 dark:text-ink-200">
                  Recordar en este equipo
                </label>
                <p id="remember-key-hint" className="text-xs text-ink-600 dark:text-ink-400">
                  Si no lo marcás, la sesión se cierra al cerrar la pestaña. No lo marques en una computadora
                  compartida.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              aria-busy={loading || undefined}
              className={`mt-6 w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 disabled:cursor-wait disabled:opacity-60 dark:hover:bg-brand-500 ${focusRing}`}
            >
              {loading ? "Verificando la clave…" : "Ingresar"}
            </button>
          </form>

          <div className="mt-7 border-t border-ink-200 pt-5 text-sm dark:border-ink-800">
            <p className="text-ink-700 dark:text-ink-300">
              <span className="font-medium text-ink-900 dark:text-white">¿No tenés clave?</span> Pedísela a quien
              administra Audio2text en tu equipo.
            </p>
            {deployment === "local" && (
              <p className="mt-2 text-xs leading-5 text-ink-600 dark:text-ink-400">
                Si lo instalaste vos en Windows, la primera clave está en <span className="font-mono">api-key.txt</span>,
                dentro de la carpeta de instalación.
              </p>
            )}
          </div>
        </div>

        <footer className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-1 text-center text-xs text-ink-600 dark:text-ink-400">
          <span>
            Servidor: <span className="font-mono">{host}</span>
          </span>
          <button
            type="button"
            onClick={() => setAboutOpen(true)}
            className={`rounded underline-offset-2 hover:text-ink-900 hover:underline dark:hover:text-white ${focusRingOnPage}`}
          >
            Acerca de Audio2text
          </button>
        </footer>
      </main>

      {onToggleTheme && (
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === "light" ? "Modo oscuro" : "Modo claro"}
          aria-label={theme === "light" ? "Activar modo oscuro" : "Activar modo claro"}
          className={`absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-lg border border-ink-200 bg-white text-ink-600 shadow-sm transition-colors hover:text-ink-900 dark:border-ink-800 dark:bg-ink-900 dark:text-ink-300 dark:hover:text-white ${focusRingOnPage}`}
        >
          {theme === "light" ? <IconMoon className="h-5 w-5" /> : <IconSun className="h-5 w-5" />}
        </button>
      )}

      <AboutDialog open={aboutOpen} systemStatus={null} deployment={deployment} onClose={() => setAboutOpen(false)} />
    </div>
  );
};
