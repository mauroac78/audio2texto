/**
 * What «Acerca de» says about the latest versions, in the words of whoever uses the app. The full
 * history is in CHANGELOG.md. A test checks that the first one is the version being built, so a
 * release cannot go out without telling what changed.
 */
export interface ReleaseNote {
  version: string;
  /** ISO date */
  date: string;
  changes: string[];
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: "0.10.2",
    date: "2026-12-19",
    changes: ["El pie de la pantalla de ingreso queda centrado."],
  },
  {
    version: "0.10.1",
    date: "2026-12-19",
    changes: ["Pantalla de ingreso más simple, sin comandos: las claves se crean en «Usuarios»."],
  },
  {
    version: "0.10.0",
    date: "2026-12-19",
    changes: [
      "Al resumen le podés pedir lo que quieras sobre el texto: un correo, las preguntas sin responder, todo lo que se dijo de un tema.",
      "En Modal, la pestaña «Servidor» muestra la placa de video que transcribe.",
    ],
  },
  {
    version: "0.9.1",
    date: "2026-12-19",
    changes: ["«Acerca de» cuenta todo lo que hace la app y las novedades de cada versión."],
  },
  {
    version: "0.9.0",
    date: "2026-12-19",
    changes: [
      "Cada punto y cada tarea del resumen muestran su minuto: al tocarlo, se escucha desde ahí.",
      "La lista marca las transcripciones «Con resumen» y, al pasar el mouse, dice de qué va cada grabación.",
    ],
  },
  {
    version: "0.8.0",
    date: "2026-12-19",
    changes: [
      "Resúmenes opcionales: un párrafo, los puntos principales y las tareas o acuerdos. Aparecen si quien administra los configuró.",
    ],
  },
];

export const CHANGELOG_URL = "https://github.com/mauroac78/audio2texto/blob/master/CHANGELOG.md";
