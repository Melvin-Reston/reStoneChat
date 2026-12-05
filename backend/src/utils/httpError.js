class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || null;
  }
}

function badRequest(message, extra) {
  return new HttpError(400, message, extra && extra.code);
}
function unauthorized(message, extra) {
  return new HttpError(401, message, (extra && extra.code) || 'UNAUTHORIZED');
}
function forbidden(message, extra) {
  return new HttpError(403, message, (extra && extra.code) || 'FORBIDDEN');
}
function notFound(message, extra) {
  return new HttpError(404, message, (extra && extra.code) || 'NOT_FOUND');
}
function conflict(message, extra) {
  return new HttpError(409, message, (extra && extra.code) || 'CONFLICT');
}

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict };
