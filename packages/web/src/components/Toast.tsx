import { useEffect, useState } from "react";

/**
 * Non-blocking replacement for `alert()`: a live region toasting one message
 * at a time (the newest wins). Screen readers announce via role="status".
 */

type Toast = { id: number; message: string; variant: "error" | "info" };
let listeners: Array<(toast: Toast) => void> = [];
let seq = 0;

/** Replaces `alert(message)` call sites; error messages render in danger color. */
export function showToast(message: string, variant: "error" | "info" = "error"): void {
  const toast = { id: ++seq, message, variant };
  for (const listener of listeners) listener(toast);
}

export function ToastHost() {
  const [current, setCurrent] = useState<Toast | null>(null);
  useEffect(() => {
    const listener = (toast: Toast): void => {
      setCurrent(toast);
      const id = toast.id;
      window.setTimeout(() => {
        setCurrent((c) => (c?.id === id ? null : c));
      }, 6000);
    };
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((l) => l !== listener);
    };
  }, []);
  if (!current) return null;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: click-to-dismiss is a convenience; the toast auto-dismisses after 6 s
    <div
      role="status"
      aria-live="assertive"
      className={`toast${current.variant === "info" ? " toast-info" : ""}`}
      onClick={() => setCurrent(null)}
    >
      {current.message}
    </div>
  );
}
