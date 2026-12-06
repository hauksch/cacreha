import { useEffect, useRef } from "react";

/**
 * Accessible modal dialogs replacing the native `confirm`/`prompt` (which
 * block the main thread and bypass focus/theme). Focus is trapped inside,
 * Escape cancels, focus returns to the previously active element on close.
 */

function useDialogRefs(open: boolean, onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    // Focus the first focusable element inside the dialog.
    panel?.querySelector<HTMLElement>("input, button")?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      // Simple focus trap: cycle within the panel.
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>("input, select, textarea, button"),
      ).filter((el) => !el.hasAttribute("disabled"));
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previousFocus.current?.focus();
    };
  }, [open, onClose]);

  return panelRef;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Bestätigen",
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const panelRef = useDialogRefs(open, onCancel);
  if (!open) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside dismiss is mouse convenience; Escape is the keyboard path
    // biome-ignore lint/a11y/useKeyWithClickEvents: same — Escape handles keyboard dismissal
    <div
      className="viewer-overlay"
      onClick={(e) => {
        // Only backdrop clicks dismiss; clicks inside the dialog bubble here but never match.
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="viewer-modal panel"
      >
        <h4 style={{ marginTop: 0 }}>{title}</h4>
        <p>{message}</p>
        <div className="right">
          <span className="spacer" style={{ flex: 1 }} />
          <button type="button" onClick={onCancel}>
            Abbrechen
          </button>
          <button type="button" className={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PromptDialog({
  open,
  title,
  label,
  placeholder,
  initialValue,
  submitLabel = "Speichern",
  onSubmit,
  onCancel,
}: {
  open: boolean;
  title: string;
  label: string;
  placeholder?: string;
  /** Seeds the input (e.g. the current value when renaming). */
  initialValue?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const panelRef = useDialogRefs(open, onCancel);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && inputRef.current) inputRef.current.value = initialValue ?? "";
  }, [open, initialValue]);
  if (!open) return null;
  const submit = (): void => {
    const value = inputRef.current?.value ?? "";
    if (value) onSubmit(value);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside dismiss is mouse convenience; Escape is the keyboard path
    // biome-ignore lint/a11y/useKeyWithClickEvents: same — Escape handles keyboard dismissal
    <div
      className="viewer-overlay"
      onClick={(e) => {
        // Only backdrop clicks dismiss; clicks inside the dialog bubble here but never match.
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="viewer-modal panel"
      >
        <h4 style={{ marginTop: 0 }}>{title}</h4>
        <input
          ref={inputRef}
          placeholder={placeholder}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          style={{ width: "100%" }}
        />
        <div className="right" style={{ marginTop: 10 }}>
          <span className="spacer" style={{ flex: 1 }} />
          <button type="button" onClick={onCancel}>
            Abbrechen
          </button>
          <button type="button" className="primary" onClick={submit}>
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
