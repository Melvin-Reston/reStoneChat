// One place for errors: every controller throws, this turns it into JSON.
const { HttpError } = require('../utils/httpError');

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  if (error && error.code === '23505') {
    return res.status(409).json({ error: 'That is already in use. Choose another.', code: 'CONFLICT' });
  }
  console.error(error);
  return res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'SERVER_ERROR' });
}

module.exports = { errorHandler };
