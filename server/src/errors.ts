const correlationId = () => 'corr_' + crypto.randomUUID().replaceAll('-', '');

export class ControlPlaneApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly recovery = 'inspect_status',
    public readonly correlation_id = correlationId(),
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ControlPlaneApiError';
  }
}
