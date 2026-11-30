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
const notFound = (message = 'Recurso não encontrado') => new AppError(404, 'NOT_FOUND', message);
const usernameTaken = () => new AppError(409, 'USERNAME_TAKEN', 'Nome de usuário já está em uso');
const emailTaken = () => new AppError(409, 'EMAIL_TAKEN', 'E-mail já está em uso');

module.exports = { AppError, validationError, unauthorized, notFound, usernameTaken, emailTaken };
