import React, { useState } from "react";
import { canNotify, notifyEnabled, setNotifyEnabled } from "../lib/notifications";
import { hintText } from "../lib/ui";

interface NotifyToggleProps {
  onChange?: (on: boolean) => void;
}

/** Asks for a browser notice when the transcripts are ready. Nothing where they are not possible. */
export const NotifyToggle: React.FC<NotifyToggleProps> = ({ onChange }) => {
  const [on, setOn] = useState(() => notifyEnabled());
  const [blocked, setBlocked] = useState(false);
  if (!canNotify()) return null;

  const toggle = async (next: boolean) => {
    setOn(next);
    const result = await setNotifyEnabled(next);
    setOn(result);
    setBlocked(next && !result);
    onChange?.(result);
  };

  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-ink-800 dark:text-ink-200">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => void toggle(e.target.checked)}
          aria-describedby="notify-hint"
          className="h-4 w-4 rounded border-ink-400 text-brand-600 dark:border-ink-600 dark:bg-ink-900"
        />
        Avisarme cuando termine
      </label>
      <p id="notify-hint" role="status" className={`mt-0.5 ${hintText}`}>
        {blocked
          ? "El navegador no dio permiso. Habilitá las notificaciones de esta página desde el ícono junto a la dirección."
          : "Con una notificación del navegador, mientras esta página siga abierta."}
      </p>
    </div>
  );
};
