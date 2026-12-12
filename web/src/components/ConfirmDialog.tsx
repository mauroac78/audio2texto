import React, { useRef } from "react";
import { btnDanger, btnSecondary } from "../lib/ui";
import { Dialog } from "./Dialog";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** In-app confirmation for destructive actions. Cancel is focused by default so Enter never destroys. */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancelar",
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      role="alertdialog"
      title={title}
      description={message}
      initialFocusRef={cancelRef}
      panelClassName="w-full max-w-sm p-5"
    >
      <div className="flex justify-end gap-2">
        <button ref={cancelRef} type="button" onClick={onCancel} className={btnSecondary}>
          {cancelLabel}
        </button>
        <button type="button" onClick={onConfirm} disabled={busy} className={btnDanger}>
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
};
