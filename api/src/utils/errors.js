/**
 * Domain/HTTP error with explicit status code and optional structured details.
 */
export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} message
   * @param {{ code?: string, details?: unknown }} [options]
   */
  constructor(statusCode, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code || 'DOMAIN_ERROR';
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}
