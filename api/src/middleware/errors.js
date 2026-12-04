import { ZodError } from 'zod';
import { ChainageValidationError } from '../services/chainageIntervals.js';
import { StateMachineError } from '../services/stateMachine.js';

export class AppError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode=400]
   * @param {unknown} [details]
   */
  constructor(message, statusCode = 400, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function notFoundHandler(req, _res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    const payload = { error: err.message };
    if (err.details !== undefined) {
      payload.details = err.details;
    }
    return res.status(err.statusCode).json(payload);
  }

  if (err instanceof ChainageValidationError) {
    const payload = { error: err.message };
    if (err.details && Object.keys(err.details).length > 0) {
      payload.details = err.details;
    }
    return res.status(err.statusCode || 400).json(payload);
  }

  if (err instanceof StateMachineError) {
    return res.status(err.statusCode || 400).json({ error: err.message });
  }

  if (err instanceof ZodError) {
    const firstIssue = err.issues[0];
    const message = firstIssue
      ? `${firstIssue.path.join('.') || 'request'}: ${firstIssue.message}`
      : 'Validation failed';
    return res.status(400).json({
      error: message,
      details: err.issues
    });
  }

  if (err instanceof SyntaxError && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON request body' });
  }

  // PostgreSQL error codes
  if (err?.code === '23505') {
    return res.status(409).json({
      error: 'Resource conflict: duplicate unique value',
      details: err.detail
    });
  }
  if (err?.code === '23503' || err?.code === '23514' || err?.code === '22P02') {
    return res.status(400).json({
      error: err.detail || err.message || 'Database constraint violation'
    });
  }

  console.error('Unhandled API error:', err);
  return res.status(500).json({ error: 'Internal server error' });
}
