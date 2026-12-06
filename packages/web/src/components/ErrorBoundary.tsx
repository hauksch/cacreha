import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Compact panes use a smaller message block. */
  compact?: boolean;
  label?: string;
}

interface State {
  error: Error | null;
}

/**
 * Renders a styled fallback instead of blanking the whole app when a child
 * subtree throws. The retry re-mounts the subtree (state resets).
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Local diagnostics only — never person data.
    console.error(
      `[ui] ${this.props.label ?? "panel"} failed:`,
      error.message,
      info.componentStack?.split("\n")[1]?.trim(),
    );
  }

  render() {
    if (this.state.error) {
      return (
        <div className="findings" style={{ padding: this.props.compact ? 12 : 24 }} role="status">
          <div className="error">
            {this.props.label ? <strong>{this.props.label}: </strong> : null}
            Anzeigefehler — {this.state.error.message}
          </div>
          <button type="button" onClick={() => this.setState({ error: null })}>
            Erneut versuchen
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
