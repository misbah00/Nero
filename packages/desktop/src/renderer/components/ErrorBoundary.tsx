import React from 'react';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Keep the failure visible in DevTools and the Electron terminal.
    console.error('Nero renderer crashed', error, info.componentStack);
  }

  override render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="boot-error">
        <h1>Nero hit a rendering error</h1>
        <pre>{this.state.error.stack ?? this.state.error.message}</pre>
        <p>Open DevTools (Ctrl/Cmd+Shift+I) for the full log, then restart the app.</p>
      </div>
    );
  }
}
