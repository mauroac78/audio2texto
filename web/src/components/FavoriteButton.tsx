import React from "react";
import { IconStar } from "./icons";

interface FavoriteButtonProps {
  isFavorite: boolean;
  onToggle: () => void;
  className?: string;
}

/** Star toggle shared by the Jobs list and the editor header. Never propagates the click. */
export const FavoriteButton: React.FC<FavoriteButtonProps> = ({ isFavorite, onToggle, className }) => {
  const label = isFavorite ? "Quitar de favoritos" : "Agregar a favoritos";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={label}
      aria-label={label}
      aria-pressed={isFavorite}
      className={`shrink-0 rounded-md p-1 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
        isFavorite
          ? "text-amber-400 hover:text-amber-500"
          : "text-slate-300 hover:text-amber-400 dark:text-slate-600 dark:hover:text-amber-400"
      } ${className || ""}`}
    >
      <IconStar filled={isFavorite} className="h-4 w-4" />
    </button>
  );
};
