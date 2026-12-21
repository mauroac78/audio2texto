import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Audio2TextClient,
  Deployment,
  getServerHealth,
  JobDetail,
  JobResult,
  JobSummary,
  SearchMatch,
  SystemStatus,
} from "./api/client";
import { JobsDashboardView } from "./components/JobsDashboardView";
import { LoginView } from "./components/LoginView";
import { UsersView } from "./components/UsersView";
import { MetricsModal } from "./components/MetricsModal";
import { AppView, Sidebar } from "./components/Sidebar";
import { TranscriptEditorView } from "./components/TranscriptEditorView";
import { NotifyToggle } from "./components/NotifyToggle";
import { UploadPanel } from "./components/UploadPanel";
import { AboutDialog } from "./components/AboutDialog";
import { BrandLogo } from "./components/BrandLogo";
import { IconMenu, IconPause } from "./components/icons";
import { btnGhostIcon, btnSecondarySm } from "./lib/ui";
import { clearStoredApiKey, readStoredApiKey, replaceStoredApiKey, storeApiKey } from "./lib/apiKey";
import { describeError } from "./lib/errors";
import { createFinishedTracker, notifyEnabled, notifyFinished } from "./lib/notifications";
import { isInProgress } from "./lib/progress";
import { applyTheme, getInitialTheme, ThemeMode, toggleThemeMode } from "./lib/theme";

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [apiKey, setApiKey] = useState<string | null>(() => readStoredApiKey());
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [activeView, setActiveView] = useState<AppView>("jobs");
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  // Once opened it stays behind the other views, so that they can be used while files are uploaded
  const [uploadOpened, setUploadOpened] = useState(false);
  const [notifyOn, setNotifyOn] = useState(() => notifyEnabled());
  const [initialViewResolved, setInitialViewResolved] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  // The moment to open it in, when it comes from a search
  const [openAt, setOpenAt] = useState<SearchMatch | null>(null);
  const [editorPlaying, setEditorPlaying] = useState(false);
  const [playerHeight, setPlayerHeight] = useState<number | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [jobCounts, setJobCounts] = useState({ total: 0, active: 0 });
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);
  const [metricsJobId, setMetricsJobId] = useState<string | null>(null);
  const [metricsData, setMetricsData] = useState<{ detail: JobDetail; result: JobResult | null } | null>(
    null
  );
  const [metricsError, setMetricsError] = useState<string | null>(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => toggleThemeMode(t)), []);
  const closeAbout = useCallback(() => setShowLicenses(false), []);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);

  const client = useMemo(() => (apiKey ? new Audio2TextClient(apiKey) : null), [apiKey]);

  const logout = useCallback(() => {
    clearStoredApiKey();
    setApiKey(null);
    setSystemStatus(null);
    setSelectedJobId(null);
    setActiveView("jobs");
    setUploadOpened(false);
    setInitialViewResolved(false);
    setMetricsJobId(null);
    setShowLicenses(false);
  }, []);

  // Where audios are processed, for the sign-in screen (null until the server answers)
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  useEffect(() => {
    if (apiKey) return;
    let cancelled = false;
    void getServerHealth()
      .then((h) => {
        if (!cancelled) setDeployment(h.deployment ?? "local");
      })
      .catch(() => {
        if (!cancelled) setDeployment(null);
      });
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  // Asked again when the key in use changes its role or is revoked
  const [statusSignal, setStatusSignal] = useState(0);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void client
      .getSystemStatus()
      .then((status) => {
        if (cancelled) return;
        setSystemStatus(status);
        setQueuePaused(status.queue_paused === true);
      })
      .catch(() => {
        if (!cancelled) logout();
      });
    return () => {
      cancelled = true;
    };
  }, [client, logout, statusSignal]);

  const isAdmin = systemStatus?.role === "admin";

  const resumeQueue = async () => {
    if (!client) return;
    setQueueError(null);
    try {
      setQueuePaused((await client.setQueuePaused(false)).queue_paused);
      setRefreshSignal((n) => n + 1);
    } catch (err) {
      setQueueError(describeError(err, "No se pudo reanudar el procesamiento.").message);
    }
  };

  const navigate = useCallback((view: AppView) => {
    setActiveView(view);
    if (view !== "editor") setOpenAt(null);
    setSidebarCollapsed(view === "editor");
  }, []);

  const openInEditor = useCallback(
    (jobId: string, at?: SearchMatch) => {
      setSelectedJobId(jobId);
      setOpenAt(at ?? null);
      navigate("editor");
    },
    [navigate]
  );

  useEffect(() => {
    if (activeView === "upload") setUploadOpened(true);
  }, [activeView]);

  // Which jobs ended since the last look; a new one for each key
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const takeFinished = useMemo(() => createFinishedTracker(), [client]);
  const lookForFinished = useCallback(
    (jobs: JobSummary[]) => notifyFinished(takeFinished(jobs), openInEditor),
    [takeFinished, openInEditor]
  );

  // Sidebar counters (and initial view: "upload" when there are no jobs yet)
  const refreshCounts = useCallback(async () => {
    if (!client) return;
    try {
      const resp = await client.listJobs({ limit: 100 });
      const active = resp.items.filter((j) => isInProgress(j)).length;
      setJobCounts({ total: resp.total, active });
      setQueuePaused(resp.queue_paused === true);
      lookForFinished(resp.items);
      if (!initialViewResolved) {
        setInitialViewResolved(true);
        if (resp.total === 0) setActiveView("upload");
      }
    } catch {
      // ignore transient errors
    }
  }, [client, initialViewResolved, lookForFinished]);

  useEffect(() => {
    void refreshCounts();
  }, [refreshCounts, refreshSignal]);

  useEffect(() => {
    // The list looks by itself, but only at what its filter and its search let through
    if (!client || jobCounts.active === 0 || (activeView === "jobs" && !notifyOn)) return;
    const id = window.setInterval(() => void refreshCounts(), activeView === "jobs" ? 10000 : 5000);
    return () => window.clearInterval(id);
  }, [client, jobCounts.active, activeView, notifyOn, refreshCounts]);

  // Metrics modal loader (opened from Jobs rows or the Editor)
  useEffect(() => {
    setMetricsData(null);
    setMetricsError(null);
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
      } catch (err) {
        if (!cancelled) setMetricsError(describeError(err, "No se pudieron cargar las métricas. Probá de nuevo.").message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, metricsJobId]);

  if (!apiKey || !client) {
    return (
      <LoginView
        deployment={deployment}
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
    <div className="flex h-screen overflow-hidden bg-ink-50 text-ink-900 dark:bg-ink-950 dark:text-ink-100">
      <Sidebar
        activeView={activeView}
        onNavigate={navigate}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        hasSelectedJob={selectedJobId !== null}
        isAdmin={isAdmin}
        isPlaying={activeView === "editor" && editorPlaying}
        activeJobsCount={jobCounts.active}
        totalJobsCount={jobCounts.total}
        theme={theme}
        onToggleTheme={toggleTheme}
        systemStatus={systemStatus}
        onOpenLicenses={() => setShowLicenses(true)}
        onLogout={logout}
        footerHeight={activeView === "editor" ? playerHeight : null}
        mobileOpen={mobileNavOpen}
        onMobileClose={closeMobileNav}
      />

      <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-ink-200 bg-white px-2 dark:border-ink-800 dark:bg-ink-900 md:hidden">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Abrir menú"
          aria-expanded={mobileNavOpen}
          className={btnGhostIcon}
        >
          <IconMenu className="h-5 w-5" />
        </button>
        <BrandLogo wordmark />
      </header>
      {queuePaused && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-100 sm:px-6"
        >
          <IconPause className="h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">El procesamiento está en pausa.</span> Lo que subas queda en cola hasta que
            {isAdmin ? " lo reanudes." : " un administrador lo reanude."}
            {queueError && <span className="block text-rose-800 dark:text-rose-300">{queueError}</span>}
          </p>
          {isAdmin && (
            <button type="button" onClick={() => void resumeQueue()} className={btnSecondarySm}>
              Reanudar procesamiento
            </button>
          )}
        </div>
      )}
      <main id="contenido" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {activeView === "jobs" && (
          <JobsDashboardView
            client={client}
            selectedJobId={selectedJobId}
            onOpenJobInEditor={openInEditor}
            onOpenMetrics={setMetricsJobId}
            onNewTranscription={() => navigate("upload")}
            onCountsChange={setJobCounts}
            onJobsSeen={lookForFinished}
            refreshSignal={refreshSignal}
            isAdmin={isAdmin}
            onQueuePausedChange={setQueuePaused}
            capabilities={systemStatus?.capabilities ?? null}
          />
        )}

        {activeView === "users" && isAdmin && (
          <UsersView
            client={client}
            onOwnKeyChanged={() => {
              navigate("jobs");
              setStatusSignal((n) => n + 1);
            }}
            onOwnKeyReplaced={(key) => {
              replaceStoredApiKey(key);
              setApiKey(key);
            }}
            onOwnKeyRenamed={() => setStatusSignal((n) => n + 1)}
          />
        )}

        {(activeView === "upload" || uploadOpened) && (
          <div hidden={activeView !== "upload"} className="mx-auto w-full max-w-3xl px-6 py-8">
            <h1 className="mb-1 text-2xl font-bold tracking-tight text-ink-900 dark:text-white">
              Nueva transcripción
            </h1>
            <p className="mb-5 text-sm text-ink-600 dark:text-ink-400">
              {systemStatus?.deployment === "modal"
                ? "Subí uno o varios audios o videos; se procesan en servidores de Modal."
                : "Subí uno o varios audios o videos; se procesan localmente en este servidor."}
            </p>
            <UploadPanel
              client={client}
              systemStatus={systemStatus}
              onJobCreated={(job: JobSummary) => {
                lookForFinished([job]); // a short one may end before the next look
                setRefreshSignal((n) => n + 1);
              }}
              onFinished={(jobs: JobSummary[]) => {
                // Somebody who went on to another view stays there
                if (activeViewRef.current !== "upload") return;
                if (jobs.length === 1) openInEditor(jobs[0].id);
                else navigate("jobs");
              }}
              footer={<NotifyToggle onChange={setNotifyOn} />}
            />
          </div>
        )}

        {activeView === "editor" && selectedJobId && (
          <TranscriptEditorView
            key={selectedJobId}
            client={client}
            jobId={selectedJobId}
            openAt={openAt}
            theme={theme}
            summaryProvider={systemStatus?.summary_provider ?? null}
            capabilities={systemStatus?.capabilities ?? null}
            onBackToJobs={() => navigate("jobs")}
            onOpenMetrics={setMetricsJobId}
            onPlayingChange={setEditorPlaying}
            onPlayerHeightChange={setPlayerHeight}
          />
        )}
      </main>
      </div>

      <MetricsModal
        isOpen={metricsJobId !== null}
        onClose={() => setMetricsJobId(null)}
        detail={metricsData?.detail ?? null}
        result={metricsData?.result ?? null}
        error={metricsError}
      />

      <AboutDialog
        open={showLicenses}
        systemStatus={systemStatus}
        deployment={systemStatus?.deployment ?? "local"}
        onClose={closeAbout}
      />
    </div>
  );
}

export default App;
