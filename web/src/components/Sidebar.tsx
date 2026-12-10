import React from "react";
import { SystemStatus } from "../api/client";
import { ThemeMode } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";
import {
  IconChevronLeft,
  IconChevronRight,
  IconEditor,
  IconJobs,
  IconLogout,
  IconMoon,
  IconPlus,
  IconInfo,
  IconSun,
} from "./icons";

export type AppView = "jobs" | "editor" | "upload";

interface SidebarProps {
  activeView: AppView;
  onNavigate: (v: AppView) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  hasSelectedJob: boolean;
  /** Audio is playing in the editor */
  isPlaying?: boolean;
  activeJobsCount: number;
  totalJobsCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  systemStatus: SystemStatus | null;
  onOpenLicenses: () => void;
  onLogout: () => void;
  /** Height of the editor's player panel: the footer matches it so both top borders line up */
  footerHeight?: number | null;
}

const navBase =
  "group relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-900";
const navActive = "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200";
const navIdle =
  "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100";
const utilBtn =
  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-900";

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onNavigate,
  collapsed,
  onToggleCollapse,
  hasSelectedJob,
  isPlaying = false,
  activeJobsCount,
  totalJobsCount,
  theme,
  onToggleTheme,
  systemStatus,
  onOpenLicenses,
  onLogout,
  footerHeight = null,
}) => {
  const badgeCount = activeJobsCount > 0 ? activeJobsCount : totalJobsCount;
  const subtitle = systemStatus ? `${systemStatus.device} · ${systemStatus.compute_type}` : null;

  return (
    <aside
      className={`flex h-screen shrink-0 flex-col border-r border-slate-200 bg-white transition-[width] duration-200 dark:border-slate-800 dark:bg-slate-900 ${
        collapsed ? "w-[68px]" : "w-60"
      }`}
    >
      {/* Header */}
      <div
        className={`flex items-center gap-2 px-3.5 pb-3 pt-4 ${
          collapsed ? "flex-col" : "justify-between"
        }`}
      >
        <BrandLogo compact={collapsed} subtitle={subtitle} />
        <button
          type="button"
          onClick={onToggleCollapse}
          title={collapsed ? "Expandir menú" : "Colapsar menú"}
          aria-label={collapsed ? "Expandir menú" : "Colapsar menú"}
          className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          {collapsed ? <IconChevronRight /> : <IconChevronLeft />}
        </button>
      </div>

      {/* Primary action */}
      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={() => onNavigate("upload")}
          title="Nueva transcripción"
          className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm font-semibold shadow-sm transition ${
            activeView === "upload"
              ? "border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-500/15 dark:text-indigo-200"
              : "border-slate-200 bg-white text-slate-800 hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-indigo-500/60"
          } ${collapsed ? "justify-center px-0" : ""}`}
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-slate-900 text-white dark:bg-indigo-500">
            <IconPlus className="h-3.5 w-3.5" />
          </span>
          {!collapsed && <span>Nueva transcripción</span>}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3">
        <button
          type="button"
          disabled={!hasSelectedJob}
          onClick={() => onNavigate("editor")}
          title={
            !hasSelectedJob
              ? "Seleccioná un trabajo en Jobs para abrir el editor"
              : isPlaying
              ? "Editor — reproduciendo audio"
              : "Editor"
          }
          className={`${navBase} ${activeView === "editor" ? navActive : navIdle} ${
            collapsed ? "justify-center px-0" : ""
          } disabled:cursor-not-allowed disabled:opacity-40`}
        >
          {/* Collapsed: the bars replace the icon instead of overlapping it */}
          {!(collapsed && isPlaying) && <IconEditor />}
          {!collapsed && <span>Editor</span>}
          {isPlaying && (
            <span
              aria-label="Reproduciendo"
              className={`flex items-end gap-[3px] ${collapsed ? "h-5 w-5 justify-center pb-0.5" : "ml-auto h-3"}`}
            >
              {[0, 150, 300].map((delay) => (
                <span
                  key={delay}
                  className="w-[3px] animate-pulse rounded-full bg-emerald-500 dark:bg-emerald-400"
                  style={{ height: delay === 150 ? "100%" : "60%", animationDelay: `${delay}ms` }}
                />
              ))}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigate("jobs")}
          title="Jobs"
          className={`${navBase} ${activeView === "jobs" ? navActive : navIdle} ${
            collapsed ? "justify-center px-0" : ""
          }`}
        >
          <span className="relative">
            <IconJobs />
            {activeJobsCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-indigo-500" />
              </span>
            )}
          </span>
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Jobs</span>
              {badgeCount > 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    activeJobsCount > 0
                      ? "bg-indigo-500 text-white"
                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {badgeCount}
                </span>
              )}
            </>
          )}
        </button>
      </nav>

      {/* Footer utilities */}
      <div
        data-sidebar-footer
        style={footerHeight ? { minHeight: footerHeight } : undefined}
        className={`space-y-1 border-t border-slate-200 px-3 dark:border-slate-800 ${
          footerHeight ? "flex flex-col justify-center py-2" : "py-3"
        }`}
      >
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === "light" ? "Modo oscuro" : "Modo claro"}
          className={`${utilBtn} ${collapsed ? "justify-center px-0" : ""}`}
        >
          {theme === "light" ? <IconMoon /> : <IconSun />}
          {!collapsed && <span>{theme === "light" ? "Modo oscuro" : "Modo claro"}</span>}
        </button>
        <button
          type="button"
          onClick={onOpenLicenses}
          title="Acerca de y licencias"
          className={`${utilBtn} ${collapsed ? "justify-center px-0" : ""}`}
        >
          <IconInfo />
          {!collapsed && <span>Acerca de</span>}
        </button>
        <button
          type="button"
          onClick={onLogout}
          title="Cerrar sesión"
          className={`${utilBtn} ${collapsed ? "justify-center px-0" : ""}`}
        >
          <IconLogout />
          {!collapsed && <span>Cerrar sesión</span>}
        </button>
      </div>
    </aside>
  );
};
