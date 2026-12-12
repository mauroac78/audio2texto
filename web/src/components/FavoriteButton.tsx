import React from "react";
import { focusRing } from "../lib/ui";
import { IconStar } from "./icons";

interface FavoriteButtonProps {
  isFavorite: boolean;
  onToggle: () => void;
  className?: string;
  /** Names the item for screen readers, e.g. the file name in a list. */
  itemName?: string;
}

/** Star toggle shared by the Jobs list and the editor header. Never propagates the click. */
export const FavoriteButton: React.FC<FavoriteButtonProps> = ({ isFavorite, onToggle, className, itemName }) => {
  const base = isFavorite ? "Quitar de favoritas" : "Marcar como favorita";
  const label = itemName ? `${base}: ${itemName}` : base;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={base}
      aria-label={label}
      aria-pressed={isFavorite}
      className={`relative z-10 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${focusRing} ${
        isFavorite
          ? "text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
          : "text-slate-500 hover:text-amber-600 dark:text-slate-400 dark:hover:text-amber-400"
      } ${className || ""}`}
    >
      <IconStar filled={isFavorite} className="h-4 w-4" />
    </button>
  );
};
