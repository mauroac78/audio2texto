import React, { useEffect, useRef } from "react";
import { SystemStatus } from "../api/client";
import { ThemeMode } from "../lib/theme";
import { ROLE_LABEL } from "../lib/format";
import { focusRing } from "../lib/ui";
import { BrandLogo } from "./BrandLogo";
import {
  IconChevronLeft,
  IconChevronRight,
  IconEditor,
  IconInfo,
  IconJobs,
  IconLogout,
  IconMoon,
  IconPlus,
  IconShield,
  IconSun,
  IconUsers,
  IconX,
} from "./icons";

export type AppView = "jobs" | "editor" | "upload" | "users";

interface SidebarProps {
  activeView: AppView;
  onNavigate: (v: AppView) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  hasSelectedJob: boolean;
  /** Shows the administrator's sections */
  isAdmin?: boolean;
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
  /** Small screens: the sidebar is a drawer over the page */
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}

const navBase = `group relative flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${focusRing}`;
const navActive = "bg-brand-50 text-brand-800 dark:bg-brand-500/15 dark:text-brand-100";
const navIdle =
  "text-ink-700 hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800/70 dark:hover:text-ink-100";
const utilBtn = `flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink-700 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800/70 dark:hover:text-ink-100 ${focusRing}`;

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onNavigate,
  collapsed: collapsedProp,
  onToggleCollapse,
  hasSelectedJob,
  isAdmin = false,
  isPlaying = false,
  activeJobsCount,
  totalJobsCount,
  theme,
  onToggleTheme,
  systemStatus,
  onOpenLicenses,
  onLogout,
  footerHeight = null,
  mobileOpen = false,
  onMobileClose,
}) => {
  // The drawer on small screens always shows labels
  const collapsed = collapsedProp && !mobileOpen;
  const onModal = systemStatus?.deployment === "modal";
  // With summaries set up the text of a transcript can leave the server; the audio never does
  const withSummaries = Boolean(systemStatus?.summary_provider);
  const whereTitle = onModal ? "En la nube" : withSummaries ? "En este servidor" : "Sin nube";
  const whereText = onModal
    ? "Los audios se procesan en servidores de Modal"
    : withSummaries
    ? "Los audios no salen de acá"
    : "Todo se procesa en este servidor";
  const WhereIcon = onModal ? IconInfo : IconShield;
  const whereLabel = onModal
    ? "En la nube: los audios se procesan en servidores de Modal"
    : withSummaries
    ? "En este servidor: los audios no salen de acá"
    : "Sin nube: todo se procesa en este servidor";

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!mobileOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onMobileClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && document.contains(opener) && opener.offsetParent !== null) opener.focus();
    };
  }, [mobileOpen, onMobileClose]);

  const go = (v: AppView) => {
    onNavigate(v);
    onMobileClose?.();
  };

  const jobsLabel =
    activeJobsCount > 0
      ? `Transcripciones, ${activeJobsCount} en curso`
      : `Transcripciones${totalJobsCount > 0 ? `, ${totalJobsCount} en total` : ""}`;
  const editorHint = "Abrí una transcripción de la lista para revisarla acá.";

  return (
    <>
      {mobileOpen && (
        <div aria-hidden="true" className="fixed inset-0 z-30 bg-ink-900/40 md:hidden" onClick={onMobileClose} />
      )}
      <aside
        aria-label="Menú principal"
        className={`fixed inset-y-0 left-0 z-40 flex h-full shrink-0 flex-col border-r border-ink-200 bg-white transition-[width,transform] duration-200 dark:border-ink-800 dark:bg-ink-900 md:static md:h-screen md:translate-x-0 ${
          mobileOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        } ${collapsed ? "w-[68px]" : "w-64 md:w-60"}`}
      >
        {/* Header */}
        <div className={`flex items-center gap-2 px-3.5 pb-3 pt-4 ${collapsed ? "flex-col" : "justify-between"}`}>
          <BrandLogo compact={collapsed} />
          <button
            type="button"
            onClick={onToggleCollapse}
            title={collapsed ? "Expandir menú" : "Colapsar menú"}
            aria-label={collapsed ? "Expandir menú" : "Colapsar menú"}
            aria-expanded={!collapsed}
            className={`hidden h-9 w-9 items-center justify-center rounded-md text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-ink-200 md:flex ${focusRing}`}
          >
            {collapsed ? <IconChevronRight /> : <IconChevronLeft />}
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onMobileClose}
            aria-label="Cerrar menú"
            className={`flex h-9 w-9 items-center justify-center rounded-md text-ink-600 hover:bg-ink-100 dark:text-ink-400 dark:hover:bg-ink-800 md:hidden ${focusRing}`}
          >
            <IconX />
          </button>
        </div>

        {/* Primary action */}
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={() => go("upload")}
            title={collapsed ? "Nueva transcripción" : undefined}
            aria-label={collapsed ? "Nueva transcripción" : undefined}
            aria-current={activeView === "upload" ? "page" : undefined}
            className={`flex min-h-11 items-center rounded-xl border text-sm font-semibold shadow-sm transition-colors ${focusRing} ${
              activeView === "upload"
                ? "border-brand-400 bg-brand-50 text-brand-800 dark:border-brand-500/60 dark:bg-brand-500/15 dark:text-brand-100"
                : "border-ink-300 bg-white text-ink-900 hover:border-brand-400 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-100 dark:hover:border-brand-500/60"
            } ${collapsed ? "mx-auto h-11 w-11 justify-center" : "w-full gap-2.5 px-3 py-2.5"}`}
          >
            <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand-600 text-white">
              <IconPlus className="h-3.5 w-3.5" />
            </span>
            {!collapsed && <span>Nueva transcripción</span>}
          </button>
        </div>

        {/* Navigation */}
        <nav aria-label="Secciones" className="flex-1 space-y-1 px-3">
          <button
            type="button"
            onClick={() => go("jobs")}
            title={collapsed ? jobsLabel : undefined}
            aria-label={collapsed ? jobsLabel : undefined}
            aria-current={activeView === "jobs" ? "page" : undefined}
            className={`${navBase} ${activeView === "jobs" ? navActive : navIdle} ${collapsed ? "justify-center !px-0" : ""}`}
          >
            <span className="relative">
              <IconJobs />
              {activeJobsCount > 0 && (
                <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-brand-600" />
                </span>
              )}
            </span>
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Transcripciones</span>
                {activeJobsCount > 0 && (
                  <span className="rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold text-white">
                    {activeJobsCount} en curso
                  </span>
                )}
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!hasSelectedJob}
            onClick={() => go("editor")}
            title={!hasSelectedJob ? editorHint : collapsed ? (isPlaying ? "Editor, reproduciendo" : "Editor") : undefined}
            aria-label={collapsed ? (isPlaying ? "Editor, reproduciendo" : "Editor") : undefined}
            aria-describedby={!hasSelectedJob && !collapsed ? "sidebar-editor-hint" : undefined}
            aria-current={activeView === "editor" ? "page" : undefined}
            className={`${navBase} ${activeView === "editor" ? navActive : navIdle} ${
              collapsed ? "justify-center !px-0" : ""
            } disabled:cursor-not-allowed disabled:text-ink-500 disabled:hover:bg-transparent dark:disabled:text-ink-500`}
          >
            {/* Collapsed: the bars replace the icon instead of overlapping it */}
            {!(collapsed && isPlaying) && <IconEditor />}
            {!collapsed && <span>Editor</span>}
            {isPlaying && (
              <span
                role="img"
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
          {!hasSelectedJob && !collapsed && (
            <p id="sidebar-editor-hint" className="px-3 pb-1 text-xs leading-5 text-ink-600 dark:text-ink-400">
              {editorHint}
            </p>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => go("users")}
              title={collapsed ? "Usuarios" : undefined}
              aria-label={collapsed ? "Usuarios" : undefined}
              aria-current={activeView === "users" ? "page" : undefined}
              className={`${navBase} ${activeView === "users" ? navActive : navIdle} ${collapsed ? "justify-center !px-0" : ""}`}
            >
              <IconUsers />
              {!collapsed && <span>Usuarios</span>}
            </button>
          )}
        </nav>

        {/* Footer utilities */}
        <div
          data-sidebar-footer
          style={footerHeight ? { minHeight: footerHeight } : undefined}
          className={`space-y-1 border-t border-ink-200 px-3 dark:border-ink-800 ${
            footerHeight ? "flex flex-col justify-center py-2" : "py-3"
          }`}
        >
          {/* Where the recordings are processed, visible in both widths (the editor keeps the menu
              collapsed). On Modal the promise is a different one, and says so. */}
          {collapsed ? (
            <p
              title={whereLabel}
              className="flex min-h-9 items-center justify-center text-brand-700 dark:text-brand-300"
            >
              <WhereIcon className="h-4 w-4" />
              <span className="sr-only">{whereLabel}</span>
            </p>
          ) : (
            <p className="mb-1 flex items-start gap-2 rounded-lg bg-brand-50 px-3 py-2 text-xs leading-5 text-brand-900 dark:bg-brand-500/10 dark:text-brand-100">
              <WhereIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-700 dark:text-brand-300" />
              <span>
                <span className="font-semibold">{whereTitle}.</span> {whereText}.
              </span>
            </p>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            title={collapsed ? (theme === "light" ? "Modo oscuro" : "Modo claro") : undefined}
            aria-label={collapsed ? (theme === "light" ? "Modo oscuro" : "Modo claro") : undefined}
            className={`${utilBtn} ${collapsed ? "justify-center !px-0" : ""}`}
          >
            {theme === "light" ? <IconMoon /> : <IconSun />}
            {!collapsed && <span>{theme === "light" ? "Modo oscuro" : "Modo claro"}</span>}
          </button>
          <button
            type="button"
            onClick={onOpenLicenses}
            title={collapsed ? "Acerca de Audio2text" : undefined}
            aria-label={collapsed ? "Acerca de Audio2text" : undefined}
            className={`${utilBtn} ${collapsed ? "justify-center !px-0" : ""}`}
          >
            <IconInfo />
            {!collapsed && <span>Acerca de</span>}
          </button>
          {systemStatus?.key_label && (
            <div
              data-session
              title={`${systemStatus.key_label} (${ROLE_LABEL[systemStatus.role ?? "user"]})`}
              className={`flex min-h-10 items-center gap-3 text-sm text-ink-700 dark:text-ink-300 ${
                collapsed ? "justify-center" : "px-3 py-1"
              }`}
            >
              <IconUsers />
              <span className={collapsed ? "sr-only" : "min-w-0 flex-1 leading-5"}>
                <span className="block truncate font-medium text-ink-900 dark:text-ink-100">{systemStatus.key_label}</span>
                <span className="block text-xs">{ROLE_LABEL[systemStatus.role ?? "user"]}</span>
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={onLogout}
            title={collapsed ? "Cerrar sesión" : undefined}
            aria-label={collapsed ? "Cerrar sesión" : undefined}
            className={`${utilBtn} ${collapsed ? "justify-center !px-0" : ""}`}
          >
            <IconLogout />
            {!collapsed && <span>Cerrar sesión</span>}
          </button>
        </div>
      </aside>
    </>
  );
};
