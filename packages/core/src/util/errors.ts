export class NeroError extends Error {
  constructor(
    message: string,
    readonly code: string = 'NERO_ERROR',
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'NeroError';
  }
}

export class ConfigError extends NeroError {
  constructor(message: string) {
    super(message, 'CONFIG_ERROR');
    this.name = 'ConfigError';
  }
}

export class ProviderError extends NeroError {
  constructor(
    message: string,
    readonly status?: number,
    readonly provider?: string,
    /** Server-provided delay hint (Retry-After), in milliseconds, when known. */
    readonly retryAfterMs?: number,
  ) {
    super(message, 'PROVIDER_ERROR');
    this.name = 'ProviderError';
  }
}

export class ToolError extends NeroError {
  constructor(message: string) {
    super(message, 'TOOL_ERROR');
    this.name = 'ToolError';
  }
}

export class ApprovalDeniedError extends NeroError {
  constructor(message: string) {
    super(message, 'APPROVAL_DENIED');
    this.name = 'ApprovalDeniedError';
  }
}
