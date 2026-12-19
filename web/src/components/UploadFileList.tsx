import React from "react";
import { formatMegabytes } from "../lib/format";
import { btnSecondarySm, hintText } from "../lib/ui";

export interface QueuedFile {
  id: number;
  file: File;
  state: "waiting" | "uploading" | "done" | "failed";
  /** Why it could not be uploaded (failed). */
  problem?: string;
}

const isBig = (file: File) => file.size > 20 * 1024 * 1024;

function note(item: QueuedFile, several: boolean): string {
  const size = formatMegabytes(item.file.size);
  if (item.state === "uploading" && several) return `${size} · subiendo…`;
  if (item.state === "done") return `${size} · subido`;
  if (!several && isBig(item.file)) return `${size} · se sube por partes y se puede pausar`;
  return size;
}

interface UploadFileListProps {
  items: QueuedFile[];
  busy: boolean;
  /** Id of the file input that "Agregar más" opens. */
  inputId: string;
  hintId: string;
  onRemove: (id: number) => void;
  onClear: () => void;
}

/** The chosen files, in the order they are uploaded. */
export const UploadFileList: React.FC<UploadFileListProps> = ({ items, busy, inputId, hintId, onRemove, onClear }) => {
  const several = items.length > 1;
  return (
    <>
      <ul aria-label="Archivos elegidos" className="-mr-2 max-h-72 space-y-3 overflow-y-auto pr-2">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-ink-900 dark:text-white" title={item.file.name}>
                {item.file.name}
              </p>
              <p className={hintText}>{note(item, several)}</p>
              {item.problem && <p className="text-sm text-rose-800 dark:text-rose-300">{item.problem}</p>}
            </div>
            {!busy && (
              <button type="button" onClick={() => onRemove(item.id)} className={btnSecondarySm}>
                Quitar
                <span className="sr-only"> {item.file.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-brand-200 pt-3 dark:border-brand-500/30">
        <p id={hintId} className={`min-w-0 flex-1 basis-48 ${hintText}`}>
          {several
            ? `${items.length} archivos. Se suben de a uno, con las mismas opciones. Si alguno ya se transcribió antes, se usa ese resultado.`
            : "Podés sumar más archivos y mandarlos juntos."}
        </p>
        {!busy && (
          <>
            {several && (
              <button type="button" onClick={onClear} className={btnSecondarySm}>
                Quitar todos
              </button>
            )}
            <label htmlFor={inputId} className={`${btnSecondarySm} cursor-pointer`}>
              Agregar más
            </label>
          </>
        )}
      </div>
    </>
  );
};
