import { useCallback, useEffect, useMemo, useState } from "react";
import { Audio2TextClient, JobSummary, SystemStatus } from "./api/client";
import { JobDetailView, MetricsOpenRequest } from "./components/JobDetailView";
import { JobList } from "./components/JobList";
import { LoginView } from "./components/LoginView";
import {
  ExportFormat,
  getPreferredExportFormat,
  UploadPanel,
} from "./components/UploadPanel";

const API_KEY_STORAGE = "a2t_api_key";

export function App() {
  const [apiKey, setApiKey] = useState<string | null>(() =>
    localStorage.getItem(API_KEY_STORAGE)
  );
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [metricsRequest, setMetricsRequest] = useState<MetricsOpenRequest | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [showLicenses, setShowLicenses] = useState(false);
  const [preferredExportFormat, setPreferredExportFormat] = useState<ExportFormat>(() =>
    getPreferredExportFormat()
  );

  const client = useMemo(
    () => (apiKey ? new Audio2TextClient(apiKey) : null),
    [apiKey]
  );

  const logout = useCallback(() => {
    localStorage.removeItem(API_KEY_STORAGE);
    setApiKey(null);
    setSystemStatus(null);
    setSelectedJobId(null);
  }, []);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void client
      .getSystemStatus()
      .then((status) => {
        if (!cancelled) setSystemStatus(status);
      })
      .catch(() => {
        if (!cancelled) logout();
      });
    return () => {
      cancelled = true;
    };
  }, [client, logout]);

  if (!apiKey || !client) {
    return (
      <LoginView
        onLogin={(key) => {
          localStorage.setItem(API_KEY_STORAGE, key);
          setApiKey(key);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-bold tracking-tight text-white">Audio2text</h1>
            {systemStatus && (
              <span className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-xs text-slate-300">
                {systemStatus.device} · {systemStatus.compute_type} ·{" "}
                {systemStatus.default_whisper_model}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowLicenses((v) => !v)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Acerca de / Licencias
            </button>
            <button
              type="button"
              onClick={logout}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Cerrar sesión
            </button>
          </div>
        </div>
      </header>

      {showLicenses && systemStatus && (
        <div className="mx-auto mt-4 max-w-7xl px-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-xs text-slate-300">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-white">Licencias de componentes y modelos activos</h2>
              <button
                type="button"
                onClick={() => setShowLicenses(false)}
                className="text-slate-400 hover:text-white"
              >
                Cerrar
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">ID</th>
                    <th className="py-1.5 pr-3">Licencia</th>
                    <th className="py-1.5 pr-3">Uso comercial</th>
                    <th className="py-1.5">Obligaciones</th>
                  </tr>
                </thead>
                <tbody>
                  {systemStatus.licenses.map((lic) => (
                    <tr key={lic.id} className="border-b border-slate-800/50">
                      <td className="py-1.5 pr-3 font-mono text-slate-200">{lic.id}</td>
                      <td className="py-1.5 pr-3">{lic.license}</td>
                      <td className="py-1.5 pr-3">{lic.commercial_use}</td>
                      <td className="py-1.5 text-slate-400">{lic.obligations}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <UploadPanel
            client={client}
            systemStatus={systemStatus}
            preferredExportFormat={preferredExportFormat}
            onPreferredExportFormatChange={setPreferredExportFormat}
            onJobCreated={(job: JobSummary) => {
              setSelectedJobId(job.id);
              setRefreshSignal((n) => n + 1);
            }}
          />
          <JobList
            client={client}
            selectedJobId={selectedJobId}
            onSelectJob={setSelectedJobId}
            onOpenMetrics={(id) => {
              setSelectedJobId(id);
              setMetricsRequest((prev) => ({ jobId: id, nonce: (prev?.nonce || 0) + 1 }));
            }}
            refreshSignal={refreshSignal}
          />
        </div>
        <div className="lg:col-span-7">
          <JobDetailView
            client={client}
            jobId={selectedJobId}
            preferredExportFormat={preferredExportFormat}
            metricsRequest={metricsRequest}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
