import { useCallback, useEffect, useMemo, useState } from "react";
import { Audio2TextClient, JobDetail, JobResult, JobSummary, SystemStatus } from "./api/client";
import { JobsDashboardView } from "./components/JobsDashboardView";
import { LoginView } from "./components/LoginView";
import { MetricsModal } from "./components/MetricsModal";
import { AppView, Sidebar } from "./components/Sidebar";
import { TranscriptEditorView } from "./components/TranscriptEditorView";
import { ExportFormat, getPreferredExportFormat, UploadPanel } from "./components/UploadPanel";
import { IconX } from "./components/icons";
import { applyTheme, getInitialTheme, ThemeMode, toggleThemeMode } from "./lib/theme";

const API_KEY_STORAGE = "a2t_api_key";
const ACTIVE_STATUSES = new Set<JobSummary["status"]>(["queued", "running", "cancelling"]);

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [apiKey, setApiKey] = useState<string | null>(() => localStorage.getItem(API_KEY_STORAGE));
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [activeView, setActiveView] = useState<AppView>("jobs");
  const [initialViewResolved, setInitialViewResolved] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [editorPlaying, setEditorPlaying] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [jobCounts, setJobCounts] = useState({ total: 0, active: 0 });
  const [showLicenses, setShowLicenses] = useState(false);
  const [metricsJobId, setMetricsJobId] = useState<string | null>(null);
  const [metricsData, setMetricsData] = useState<{ detail: JobDetail; result: JobResult | null } | null>(
    null
  );
  const [preferredExportFormat, setPreferredExportFormat] = useState<ExportFormat>(() =>
    getPreferredExportFormat()
  );

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => toggleThemeMode(t)), []);

  const client = useMemo(() => (apiKey ? new Audio2TextClient(apiKey) : null), [apiKey]);

  const logout = useCallback(() => {
    localStorage.removeItem(API_KEY_STORAGE);
    setApiKey(null);
    setSystemStatus(null);
    setSelectedJobId(null);
    setActiveView("jobs");
    setInitialViewResolved(false);
    setMetricsJobId(null);
    setShowLicenses(false);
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

  // Sidebar counters (and initial view: "upload" when there are no jobs yet)
  const refreshCounts = useCallback(async () => {
    if (!client) return;
    try {
      const resp = await client.listJobs({ limit: 100 });
      const active = resp.items.filter((j) => ACTIVE_STATUSES.has(j.status)).length;
      setJobCounts({ total: resp.total, active });
      if (!initialViewResolved) {
        setInitialViewResolved(true);
        if (resp.total === 0) setActiveView("upload");
      }
    } catch {
      // ignore transient errors
    }
  }, [client, initialViewResolved]);

  useEffect(() => {
    void refreshCounts();
  }, [refreshCounts, refreshSignal]);

  useEffect(() => {
    if (!client || jobCounts.active === 0 || activeView === "jobs") return;
    const id = window.setInterval(() => void refreshCounts(), 5000);
    return () => window.clearInterval(id);
  }, [client, jobCounts.active, activeView, refreshCounts]);

  // Metrics modal loader (opened from Jobs rows or the Editor)
  useEffect(() => {
    setMetricsData(null);
    if (!client || !metricsJobId) return;
    let cancelled = false;
    void (async () => {
      try {
        const detail = await client.getJob(metricsJobId);
        let result: JobResult | null = null;
        if (detail.status === "completed") {
          try {
            result = await client.getJobResult(metricsJobId, false);
          } catch {
            result = null;
          }
        }
        if (!cancelled) setMetricsData({ detail, result });
      } catch {
        if (!cancelled) setMetricsJobId(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, metricsJobId]);

  const navigate = useCallback((view: AppView) => {
    setActiveView(view);
    setSidebarCollapsed(view === "editor");
  }, []);

  const openInEditor = useCallback(
    (jobId: string) => {
      setSelectedJobId(jobId);
      navigate("editor");
    },
    [navigate]
  );

  if (!apiKey || !client) {
    return (
      <LoginView
        theme={theme}
        onToggleTheme={toggleTheme}
        onLogin={(key) => {
          localStorage.setItem(API_KEY_STORAGE, key);
          setApiKey(key);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar
        activeView={activeView}
        onNavigate={navigate}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        hasSelectedJob={selectedJobId !== null}
        isPlaying={activeView === "editor" && editorPlaying}
        activeJobsCount={jobCounts.active}
        totalJobsCount={jobCounts.total}
        theme={theme}
        onToggleTheme={toggleTheme}
        systemStatus={systemStatus}
        onOpenLicenses={() => setShowLicenses(true)}
        onLogout={logout}
      />

      <div className="min-w-0 flex-1 overflow-y-auto">
        {activeView === "jobs" && (
          <JobsDashboardView
            client={client}
            selectedJobId={selectedJobId}
            onOpenJobInEditor={openInEditor}
            onOpenMetrics={setMetricsJobId}
            onNewTranscription={() => navigate("upload")}
            onCountsChange={setJobCounts}
            refreshSignal={refreshSignal}
          />
        )}

        {activeView === "upload" && (
          <div className="mx-auto w-full max-w-3xl px-6 py-8">
            <h1 className="mb-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Nueva transcripción
            </h1>
            <p className="mb-5 text-sm text-slate-500 dark:text-slate-400">
              Subí un audio o video; se procesa localmente en este servidor.
            </p>
            <UploadPanel
              client={client}
              systemStatus={systemStatus}
              preferredExportFormat={preferredExportFormat}
              onPreferredExportFormatChange={setPreferredExportFormat}
              onJobCreated={(job: JobSummary) => {
                setRefreshSignal((n) => n + 1);
                openInEditor(job.id);
              }}
            />
          </div>
        )}

        {activeView === "editor" && selectedJobId && (
          <TranscriptEditorView
            key={selectedJobId}
            client={client}
            jobId={selectedJobId}
            theme={theme}
            preferredExportFormat={preferredExportFormat}
            onBackToJobs={() => navigate("jobs")}
            onOpenMetrics={setMetricsJobId}
            onPlayingChange={setEditorPlaying}
          />
        )}
      </div>

      {metricsData && (
        <MetricsModal
          isOpen={metricsJobId !== null}
          onClose={() => setMetricsJobId(null)}
          detail={metricsData.detail}
          result={metricsData.result}
        />
      )}

      {showLicenses && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="licenses-title"
          onClick={() => setShowLicenses(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm dark:bg-slate-950/80"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div>
                <h2 id="licenses-title" className="text-lg font-semibold text-slate-900 dark:text-white">
                  Licencias y servidor
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Componentes y modelos activos en esta instalación.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLicenses(false)}
                aria-label="Cerrar"
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <IconX />
              </button>
            </div>

            {systemStatus ? (
              <>
                <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                  {[
                    ["Hardware", `${systemStatus.device} · ${systemStatus.compute_type}`],
                    ["Modelo por defecto", systemStatus.default_whisper_model],
                    ["Modo ASR", systemStatus.asr_mode],
                    ["Python", systemStatus.python_version],
                    ["FFmpeg", systemStatus.ffmpeg_version || "—"],
                    ["Cola", String(systemStatus.queue_length)],
                    ["Diarización", systemStatus.capabilities.diarization ? "Disponible" : "No disponible"],
                    ["Traducción", systemStatus.capabilities.translation_backend],
                    ["Modo offline", systemStatus.capabilities.offline_mode ? "Sí" : "No"],
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60"
                    >
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{k}</p>
                      <p className="truncate font-medium text-slate-800 dark:text-slate-100" title={v}>
                        {v}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <tr>
                        <th className="py-1.5 pr-3">ID</th>
                        <th className="py-1.5 pr-3">Licencia</th>
                        <th className="py-1.5 pr-3">Uso comercial</th>
                        <th className="py-1.5">Obligaciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {systemStatus.licenses.map((lic) => (
                        <tr
                          key={lic.id}
                          className="border-b border-slate-100 text-slate-700 dark:border-slate-800/50 dark:text-slate-300"
                        >
                          <td className="py-1.5 pr-3 font-mono text-slate-900 dark:text-slate-200">{lic.id}</td>
                          <td className="py-1.5 pr-3">{lic.license}</td>
                          <td className="py-1.5 pr-3">{lic.commercial_use}</td>
                          <td className="py-1.5 text-slate-500 dark:text-slate-400">{lic.obligations}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="mt-4 text-sm text-slate-500">Cargando estado del servidor...</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
