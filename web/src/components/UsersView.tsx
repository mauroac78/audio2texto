import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ApiKeyInfo, ApiKeyRole, Audio2TextClient } from "../api/client";
import { describeError } from "../lib/errors";
import { formatDateTime, relativeTime, ROLE_LABEL } from "../lib/format";
import { btnPrimary, btnSecondary, btnSecondarySm, hintText, inputBase, labelText, panelHeading } from "../lib/ui";
import { ConfirmDialog } from "./ConfirmDialog";
import { Dialog } from "./Dialog";
import { Menu } from "./Menu";
import { IconAlert, IconCheck, IconCopy, IconMore } from "./icons";

interface UsersViewProps {
  client: Audio2TextClient;
  /** The key in use lost its role or was revoked: the app has to ask again who it is. */
  onOwnKeyChanged: () => void;
  /** The key in use was replaced: the old one no longer works, the app has to go on with this one. */
  onOwnKeyReplaced: (key: string) => void;
  onOwnKeyRenamed: () => void;
}

type PendingChange = { kind: "revoke" | "regenerate" | "promote" | "demote"; target: ApiKeyInfo };

const CHANGE_TEXT: Record<PendingChange["kind"], { title: string; confirm: string; body: string }> = {
  revoke: {
    title: "¿Anular esta clave?",
    confirm: "Anular clave",
    body: "Quien la usa pierde el acceso enseguida y no se puede reactivar. Sus transcripciones no se borran.",
  },
  regenerate: {
    title: "¿Generar una clave nueva?",
    confirm: "Generar clave nueva",
    body: "La clave anterior deja de funcionar enseguida. Conserva el nombre, el rol y las transcripciones.",
  },
  promote: {
    title: "¿Hacer administrador?",
    confirm: "Hacer administrador",
    body: "Va a poder ver, editar y borrar las transcripciones de todos, pausar el procesamiento y manejar las claves.",
  },
  demote: {
    title: "¿Quitar administrador?",
    confirm: "Quitar administrador",
    body: "Deja de manejar las claves y el procesamiento.",
  },
};

/** The administrator's screen: who can use Audio2text, one API key per person. */
export const UsersView: React.FC<UsersViewProps> = ({
  client,
  onOwnKeyChanged,
  onOwnKeyReplaced,
  onOwnKeyRenamed,
}) => {
  const [keys, setKeys] = useState<ApiKeyInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<ApiKeyRole>("user");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ label: string; apiKey: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState<ApiKeyInfo | null>(null);
  const [newLabel, setNewLabel] = useState("");
  const renameRef = useRef<HTMLInputElement | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);

  const load = useCallback(async () => {
    try {
      setKeys((await client.listKeys()).items);
    } catch (err) {
      setError(describeError(err, "No se pudo cargar la lista de usuarios.").message);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      const resp = await client.createKey(name, role);
      setCreated({ label: resp.key.label, apiKey: resp.api_key });
      setCopied(false);
      setLabel("");
      setRole("user");
      await load();
    } catch (err) {
      setError(describeError(err, "No se pudo crear la clave.").message);
    } finally {
      setBusy(false);
    }
  };

  const applyPending = async () => {
    if (!pending) return;
    const { kind, target } = pending;
    setBusy(true);
    setError(null);
    try {
      if (kind === "regenerate") {
        const resp = await client.regenerateKey(target.id);
        setCreated({ label: resp.key.label, apiKey: resp.api_key });
        setCopied(false);
        if (target.is_current) onOwnKeyReplaced(resp.api_key); // the list reloads with the new client
        else await load();
        return;
      }
      if (kind === "revoke") await client.revokeKey(target.id);
      else await client.updateKey(target.id, { role: kind === "promote" ? "admin" : "user" });
      if (target.is_current) onOwnKeyChanged();
      else await load();
    } catch (err) {
      setError(describeError(err, "No se pudo cambiar la clave.").message);
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const rename = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newLabel.trim();
    if (!renaming || !name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.updateKey(renaming.id, { label: name });
      if (renaming.is_current) onOwnKeyRenamed();
      await load();
    } catch (err) {
      setError(describeError(err, "No se pudo cambiar el nombre.").message);
    } finally {
      setBusy(false);
      setRenaming(null);
    }
  };

  const copyKey = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.apiKey);
      setCopied(true);
    } catch {
      setCopied(false); // the key stays on screen to be selected by hand
    }
  };

  const text = pending ? CHANGE_TEXT[pending.kind] : null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <ConfirmDialog
        open={pending !== null}
        title={text?.title ?? ""}
        message={
          <>
            <p className="break-all font-medium text-ink-900 dark:text-white">{pending?.target.label}</p>
            <p className="mt-2">{text?.body}</p>
            {pending?.target.is_current && pending.kind !== "promote" && (
              <p className="mt-2 font-medium">Es la clave que estás usando ahora.</p>
            )}
          </>
        }
        confirmLabel={text?.confirm ?? ""}
        busy={busy}
        onConfirm={() => void applyPending()}
        onCancel={() => {
          if (!busy) setPending(null);
        }}
      />

      <Dialog
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title="Cambiar nombre"
        initialFocusRef={renameRef}
        panelClassName="w-full max-w-sm p-5"
      >
        <form onSubmit={(e) => void rename(e)}>
          <label htmlFor="rename-key" className={labelText}>
            Nombre de usuario
          </label>
          <input
            ref={renameRef}
            id="rename-key"
            type="text"
            autoComplete="off"
            maxLength={120}
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            className={`${inputBase} mt-1 px-3 py-2`}
          />
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setRenaming(null)} className={btnSecondary}>
              Cancelar
            </button>
            <button type="submit" disabled={busy || !newLabel.trim()} className={btnPrimary}>
              Guardar
            </button>
          </div>
        </form>
      </Dialog>

      <h1 className="text-2xl font-bold tracking-tight text-ink-900 dark:text-white">Usuarios</h1>
      <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-400">Cada persona entra con su propia clave.</p>

      {error && (
        <p
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </p>
      )}

      {created ? (
        <section
          aria-labelledby="new-key-title"
          className="mt-5 rounded-xl border border-brand-400 bg-brand-50 p-4 dark:border-brand-500/60 dark:bg-brand-500/10"
        >
          <h2 id="new-key-title" className={panelHeading}>
            Clave de {created.label}
          </h2>
          <p className="mt-1 text-sm text-ink-700 dark:text-ink-300">
            Copiala y guardala ahora, o pasásela a esa persona: no se vuelve a mostrar.
          </p>
          <code className="mt-3 block select-all break-all rounded-lg bg-white px-3 py-2 font-mono text-sm text-ink-900 dark:bg-ink-900 dark:text-ink-100">
            {created.apiKey}
          </code>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => void copyKey()} className={btnPrimary}>
              {copied ? <IconCheck className="h-4 w-4" /> : <IconCopy className="h-4 w-4" />}
              <span aria-live="polite">{copied ? "Copiada" : "Copiar clave"}</span>
            </button>
            <button type="button" onClick={() => setCreated(null)} className={btnSecondary}>
              Ya la guardé
            </button>
          </div>
        </section>
      ) : (
        <form
          onSubmit={(e) => void create(e)}
          className="mt-5 flex flex-wrap items-end gap-3 rounded-xl border border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-900"
        >
          <div className="min-w-[12rem] flex-1">
            <label htmlFor="new-key-label" className={labelText}>
              Nombre de usuario
            </label>
            <input
              id="new-key-label"
              type="text"
              autoComplete="off"
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className={`${inputBase} mt-1 px-3 py-2`}
            />
          </div>
          <div>
            <label htmlFor="new-key-role" className={labelText}>
              Rol
            </label>
            <select
              id="new-key-role"
              value={role}
              onChange={(e) => setRole(e.target.value as ApiKeyRole)}
              className={`${inputBase} mt-1 w-auto py-2 pl-3 pr-8`}
            >
              <option value="user">Usuario</option>
              <option value="admin">Administrador</option>
            </select>
          </div>
          <button type="submit" disabled={busy || !label.trim()} className={btnPrimary}>
            Crear clave
          </button>
          {role === "admin" && (
            <p className={`w-full ${hintText}`}>
              Un administrador ve las transcripciones de todos y maneja las claves y el procesamiento.
            </p>
          )}
        </form>
      )}

      {keys === null ? (
        !error && (
          <p role="status" className="mt-5 text-sm text-ink-600 dark:text-ink-400">
            Cargando…
          </p>
        )
      ) : (
        <ul aria-label="Claves" className="mt-5 space-y-2.5">
          {keys.map((k) => (
            <li
              key={k.id}
              className={`flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-white px-4 py-3 dark:border-ink-800 dark:bg-ink-900 ${
                k.is_active ? "" : "opacity-70"
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold text-ink-900 dark:text-ink-100">
                  {k.label}
                  {k.is_current && (
                    <span className="ml-2 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-brand-800 dark:bg-brand-500/20 dark:text-brand-100">
                      Tu clave
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-400">
                  {k.is_active ? ROLE_LABEL[k.role] : "Anulada"}
                  {" · "}
                  <span title="Comienzo de la clave, para reconocerla" className="font-mono text-xs">
                    {k.key_prefix}…
                  </span>
                  {" · "}
                  {k.last_used_at ? (
                    <span title={formatDateTime(k.last_used_at)}>Último uso {relativeTime(k.last_used_at, Date.now())}</span>
                  ) : (
                    "Nunca se usó"
                  )}
                </p>
              </div>
              {k.is_active && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPending({ kind: "regenerate", target: k })}
                    className={btnSecondarySm}
                  >
                    Generar clave nueva
                    <span className="sr-only"> para {k.label}</span>
                  </button>
                  <Menu
                    label={`Más acciones para ${k.label}`}
                    trigger={<IconMore className="h-5 w-5" />}
                    items={[
                      {
                        label: "Cambiar nombre…",
                        onSelect: () => {
                          setNewLabel(k.label);
                          setRenaming(k);
                        },
                      },
                      k.role === "admin"
                        ? { label: "Quitar administrador…", onSelect: () => setPending({ kind: "demote", target: k }) }
                        : { label: "Hacer administrador…", onSelect: () => setPending({ kind: "promote", target: k }) },
                      { label: "Anular…", danger: true, onSelect: () => setPending({ kind: "revoke", target: k }) },
                    ]}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
