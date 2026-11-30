class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const validationError = (details, message = 'Dados inválidos') =>
  new AppError(400, 'VALIDATION_ERROR', message, details);
const unauthorized = (code, message) => new AppError(401, code, message);
const forbidden = (message = 'Acesso negado a esta conversa') => new AppError(403, 'FORBIDDEN', message);
const notFound = (message = 'Recurso não encontrado') => new AppError(404, 'NOT_FOUND', message);

module.exports = { AppError, validationError, unauthorized, forbidden, notFound };
