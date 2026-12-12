import { useCallback, useEffect, useMemo, useState } from "react";
import { Audio2TextClient, JobDetail, JobResult, JobSummary, SystemStatus } from "./api/client";
import { JobsDashboardView } from "./components/JobsDashboardView";
import { LoginView } from "./components/LoginView";
import { MetricsModal } from "./components/MetricsModal";
import { AppView, Sidebar } from "./components/Sidebar";
import { TranscriptEditorView } from "./components/TranscriptEditorView";
import { ExportFormat, getPreferredExportFormat, UploadPanel } from "./components/UploadPanel";
import { AboutDialog } from "./components/AboutDialog";
import { clearStoredApiKey, readStoredApiKey, storeApiKey } from "./lib/apiKey";
import { applyTheme, getInitialTheme, ThemeMode, toggleThemeMode } from "./lib/theme";

const ACTIVE_STATUSES = new Set<JobSummary["status"]>(["queued", "running", "cancelling"]);

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [apiKey, setApiKey] = useState<string | null>(() => readStoredApiKey());
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [activeView, setActiveView] = useState<AppView>("jobs");
  const [initialViewResolved, setInitialViewResolved] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [editorPlaying, setEditorPlaying] = useState(false);
  const [playerHeight, setPlayerHeight] = useState<number | null>(null);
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
  const closeAbout = useCallback(() => setShowLicenses(false), []);

  const client = useMemo(() => (apiKey ? new Audio2TextClient(apiKey) : null), [apiKey]);

  const logout = useCallback(() => {
    clearStoredApiKey();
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
        onLogin={(key, _label, remember) => {
          storeApiKey(key, remember);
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
        footerHeight={activeView === "editor" ? playerHeight : null}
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
            onPlayerHeightChange={setPlayerHeight}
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

      <AboutDialog open={showLicenses} systemStatus={systemStatus} onClose={closeAbout} />
    </div>
  );
}

export default App;
