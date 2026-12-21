import { KeyboardEvent as ReactKeyboardEvent, ReactNode, useState } from "react";
import type { Deployment, SystemStatus } from "../api/client";
import { APP_NAME, APP_VERSION, CATEGORY_LABEL, commercialUseLabel, THIRD_PARTY_SOFTWARE } from "../lib/legal";
import { Dialog } from "./Dialog";
import { IconX } from "./icons";
import { formatDay } from "../lib/format";
import { CHANGELOG_URL, RELEASE_NOTES } from "../lib/releaseNotes";
import { translatorName } from "../lib/translators";
import { btnGhostIcon, focusRing } from "../lib/ui";

type Tab = "about" | "licenses" | "legal" | "server";

const TABS: Array<[Tab, string]> = [
  ["about", "Acerca de"],
  ["licenses", "Licencias"],
  ["legal", "Aviso legal"],
  ["server", "Servidor"],
];

interface AboutDialogProps {
  open: boolean;
  systemStatus: SystemStatus | null;
  /** Where the recordings are processed; null while unknown (the privacy section then says nothing). */
  deployment?: Deployment | null;
  onClose: () => void;
}

const linkClass = `rounded-sm text-brand-700 underline underline-offset-2 hover:text-brand-900 dark:text-brand-300 dark:hover:text-brand-200 ${focusRing}`;

function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {children}
    </a>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5 first:mt-0">
      <h3 className="mb-2 text-sm font-semibold text-ink-900 dark:text-white">{title}</h3>
      <div className="space-y-2 text-sm leading-relaxed text-ink-600 dark:text-ink-300">{children}</div>
    </section>
  );
}

/** What the app does, one line per thing. The summary is listed only where it is set up. */
function features(summaryProvider: string | null | undefined): Array<[string, string]> {
  return [
    ["Transcribe", "audio y video, desde notas cortas hasta grabaciones de varias horas, y detecta el idioma."],
    ["Distingue las voces", "y muestra quién habla en cada momento. Podés ponerles nombre, unirlas o separarlas."],
    ["Traduce", "el texto y lo muestra junto al original, también después de transcribir y sin volver a subir el audio."],
    ...(summaryProvider
      ? ([["Resume", "cada grabación, con los puntos principales y el minuto para escucharlos, y te responde lo que le pidas sobre el texto."]] as Array<
          [string, string]
        >)
      : []),
    ["Ayuda a revisar", "con el texto que sigue al audio palabra por palabra, lo dudoso señalado y el original siempre guardado."],
    ["Muestra el video", "en capturas, para ubicar lo que se estaba viendo."],
    ["Exporta", "en texto, subtítulos (SRT y VTT) y JSON."],
  ];
}

export function AboutDialog({ open, systemStatus, deployment = "local", onClose }: AboutDialogProps) {
  const [tab, setTab] = useState<Tab>("about");

  if (!open) return null;
  const licenses = systemStatus?.licenses ?? [];

  // Tabs follow the ARIA pattern: arrows move between them, Home/End jump to the ends.
  const onTabKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const i = TABS.findIndex(([id]) => id === tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next][0]);
    document.getElementById(`about-tab-${TABS[next][0]}`)?.focus();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy="about-title"
      panelClassName="flex w-full max-w-3xl flex-col overflow-hidden"
    >
        <div className="flex items-start justify-between gap-4 px-6 pt-6">
          <div>
            <h2 id="about-title" className="text-lg font-semibold text-ink-900 dark:text-white">
              Acerca de {APP_NAME}
            </h2>
            <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-400">Versión {APP_VERSION}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className={btnGhostIcon}>
            <IconX />
          </button>
        </div>

        <div role="tablist" aria-label="Secciones" className="mt-4 flex shrink-0 gap-1 overflow-x-auto overflow-y-hidden border-b border-ink-200 px-6 dark:border-ink-800">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              id={`about-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls="about-tabpanel"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={onTabKey}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${focusRing} ${
                tab === id
                  ? "border-brand-600 text-brand-700 dark:border-brand-400 dark:text-brand-300"
                  : "border-transparent text-ink-600 hover:text-ink-900 dark:text-ink-400 dark:hover:text-ink-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* key remounts the panel so each tab starts scrolled to the top */}
        <div key={tab} id="about-tabpanel" role="tabpanel" aria-labelledby={`about-tab-${tab}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-6 py-5 focus-visible:outline-none">
          {tab === "about" && (
            <>
              <Section title="Qué hace">
                <p>
                  {APP_NAME} convierte grabaciones en texto que se puede leer, corregir, buscar y compartir.
                </p>
                <ul className="list-disc space-y-1.5 pl-5 marker:text-brand-500">
                  {features(systemStatus?.summary_provider).map(([name, text]) => (
                    <li key={name}>
                      <span className="font-medium text-ink-900 dark:text-white">{name}</span> {text}
                    </li>
                  ))}
                </ul>
              </Section>
              <Section title="Novedades">
                {RELEASE_NOTES.slice(0, 3).map((r) => (
                  <div key={r.version}>
                    <p className="font-medium text-ink-900 dark:text-white">
                      Versión {r.version}{" "}
                      <span className="font-normal text-ink-600 dark:text-ink-400">· {formatDay(r.date)}</span>
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-brand-500">
                      {r.changes.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                <p>
                  <ExtLink href={CHANGELOG_URL}>Ver los cambios de todas las versiones</ExtLink>
                </p>
              </Section>
              <Section title="Privacidad">
                {deployment === "modal" ? (
                  <p>
                    Los archivos se procesan en servidores de Modal, en Estados Unidos: el audio, el video, las
                    transcripciones y las capturas se guardan allí. La lista de trabajos y el texto de las
                    transcripciones se guardan en una base de datos de Neon. Quien administra Audio2text puede ver todos los trabajos.
                  </p>
                ) : deployment === "local" ? (
                  <p>
                    Los archivos se procesan localmente en este servidor: el audio, el video, las transcripciones y
                    las capturas{" "}
                    {systemStatus?.summary_provider ? "se guardan acá" : "no se envían a servicios externos"}. La
                    conexión a internet solo se usa para descargar modelos cuando se instalan
                    {systemStatus?.summary_provider ? " y para hacer resúmenes" : ""}.
                  </p>
                ) : null}
                {systemStatus?.summary_provider && (
                  <p>
                    Solo si alguien toca «Resumir», el texto de esa transcripción y lo que se pida se mandan a {systemStatus.summary_provider}{" "}
                    para escribir el resumen. El audio y el nombre del archivo no se mandan.
                  </p>
                )}
              </Section>
              <Section title="Construido con">
                <p>
                  Modelos Whisper de OpenAI (convertidos por SYSTRAN y Mobius Labs), modelos de pyannote para
                  identificar hablantes, Argos Translate con modelos OPUS-MT{" "}
                  {systemStatus?.capabilities.translators?.some((t) => t.id === "hymt3") ? "y Hy-MT3 de Tencent " : ""}
                  para traducir y FFmpeg para procesar audio y video.
                  {systemStatus?.summary_provider ? ` Los resúmenes los escribe ${systemStatus.summary_provider}.` : ""} El
                  detalle de cada licencia está en la pestaña{" "}
                  <button type="button" className={linkClass} onClick={() => setTab("licenses")}>
                    Licencias
                  </button>
                  .
                </p>
              </Section>
            </>
          )}

          {tab === "licenses" && (
            <>
              <Section title="Modelos de IA de esta instalación">
                <p className="text-xs text-ink-600 dark:text-ink-400">
                  Se usan sin modificaciones, tal como los publican sus autores.
                </p>
                {licenses.length === 0 && <p>No hay modelos activos.</p>}
                <ul className="space-y-2">
                  {licenses.map((lic) => (
                    <li
                      key={lic.id}
                      className="rounded-lg border border-ink-200 px-3 py-2.5 dark:border-ink-800"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <p className="font-medium text-ink-900 dark:text-white">
                          {lic.alias ?? lic.id}{" "}
                          <span className="text-xs font-normal text-ink-600 dark:text-ink-400">
                            · {CATEGORY_LABEL[lic.category] ?? lic.category}
                          </span>
                        </p>
                        <p className="text-xs text-ink-600 dark:text-ink-400">
                          Uso comercial: {commercialUseLabel(lic.commercial_use)}
                        </p>
                      </div>
                      {lic.attribution && <p className="mt-1 text-xs">Autoría: {lic.attribution}</p>}
                      <p className="mt-1 text-xs">
                        Licencia:{" "}
                        {lic.license_url ? <ExtLink href={lic.license_url}>{lic.license}</ExtLink> : lic.license}
                        {lic.source_url && (
                          <>
                            {" · "}
                            <ExtLink href={lic.source_url}>Fuente del modelo</ExtLink>
                          </>
                        )}
                      </p>
                    </li>
                  ))}
                </ul>
              </Section>

              <Section title="Software de terceros">
                <ul className="divide-y divide-ink-100 dark:divide-ink-800">
                  {THIRD_PARTY_SOFTWARE.map((c) => (
                    <li key={c.name} className="flex flex-wrap justify-between gap-x-4 py-1.5 text-xs">
                      <span>
                        <ExtLink href={c.url}>{c.name}</ExtLink>
                        <span className="text-ink-600 dark:text-ink-400"> — {c.purpose}</span>
                        {c.note && <span className="block text-ink-600 dark:text-ink-400">{c.note}</span>}
                      </span>
                      <span className="text-ink-700 dark:text-ink-300">{c.license}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-ink-600 dark:text-ink-400">
                  Los avisos completos están en el archivo THIRD_PARTY_NOTICES.md del proyecto.
                </p>
              </Section>
            </>
          )}

          {tab === "legal" && (
            <>
              <Section title="Resultados generados automáticamente">
                <p>
                  Las transcripciones, la identificación de hablantes, las traducciones y los resúmenes los genera una
                  inteligencia artificial y pueden tener errores: palabras mal reconocidas, frases atribuidas a la persona
                  equivocada o traducciones imprecisas. Revisalas antes de usarlas para tomar decisiones, publicarlas
                  o presentarlas en ámbitos legales, médicos o laborales.
                </p>
              </Section>
              <Section title="Derechos sobre las grabaciones">
                <p>
                  Quien sube un archivo es responsable de tener derecho a procesarlo: el consentimiento de las personas
                  grabadas cuando la ley lo exija y los derechos de autor del contenido, por ejemplo en videos o
                  podcasts de terceros. Las transcripciones y traducciones de una obra protegida son obras derivadas.
                </p>
              </Section>
              <Section title="Datos personales">
                <p>
                  Las grabaciones contienen voces y datos personales. En Argentina su tratamiento se rige por la Ley
                  25.326 de Protección de Datos Personales. Guardá solo lo necesario y eliminá los trabajos que ya no
                  uses: al eliminar un trabajo se borran la transcripción, la traducción, el resumen, el audio y las capturas.
                </p>
              </Section>
              <Section title="Licencias de los modelos">
                <p>
                  Los modelos de pyannote son de acceso restringido: para descargarlos hay que aceptar sus condiciones
                  con una cuenta de Hugging Face. La app bloquea los modelos que no permiten uso comercial, salvo que
                  se habilite expresamente; los marcados "con condiciones" requieren revisar sus términos antes de un
                  uso comercial.
                </p>
              </Section>
              <Section title="Si distribuís la aplicación">
                <p>
                  FFmpeg se usa como programa externo. Si se entrega {APP_NAME} junto con FFmpeg, por ejemplo en un
                  instalador, hay que cumplir su licencia GPL: incluir el aviso de licencia y ofrecer su código
                  fuente. Lo mismo vale para mantener los avisos MIT, Apache y CC-BY de la pestaña Licencias.
                </p>
              </Section>
              <p className="mt-5 text-xs text-ink-600 dark:text-ink-400">
                Este resumen es informativo y no constituye asesoramiento legal.
              </p>
            </>
          )}

          {tab === "server" &&
            (systemStatus ? (
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                {[
                  ...(systemStatus.gpu_name ? [["Placa de video", systemStatus.gpu_name]] : []),
                  ["Hardware", `${formatDevice(systemStatus.device)} · ${systemStatus.compute_type}`],
                  ["Modelo por defecto", systemStatus.default_whisper_model],
                  ["Modo ASR", systemStatus.asr_mode],
                  ["Python", systemStatus.python_version],
                  ["FFmpeg", systemStatus.ffmpeg_version || "—"],
                  ["Cola", String(systemStatus.queue_length)],
                  ["Diarización", systemStatus.capabilities.diarization ? "Disponible" : "No disponible"],
                  [
                    "Traducción",
                    systemStatus.capabilities.translators
                      ? systemStatus.capabilities.translators.map((t) => translatorName(t.id)).join(", ") ||
                        "No disponible"
                      : systemStatus.capabilities.translation_backend,
                  ],
                  ["Resúmenes", systemStatus.summary_provider || "Sin configurar"],
                  ["Modo offline", systemStatus.capabilities.offline_mode ? "Sí" : "No"],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    className={`rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 dark:border-ink-800 dark:bg-ink-950/60 ${
                      k === "Placa de video" ? "col-span-full" : ""
                    }`}
                  >
                    <p className="text-xs text-ink-600 dark:text-ink-400">{k}</p>
                    <p className="truncate font-medium text-ink-800 dark:text-ink-100" title={v}>
                      {v}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-ink-600 dark:text-ink-400">Cargando estado del servidor...</p>
            ))}
        </div>
    </Dialog>
  );
}

/** "cuda" -> "GPU (CUDA)", "cpu" -> "CPU"; anything else as reported. */
function formatDevice(device: string): string {
  const d = device.toLowerCase();
  if (d.startsWith("cuda")) return "GPU (CUDA)";
  if (d === "cpu") return "CPU";
  return device;
}
