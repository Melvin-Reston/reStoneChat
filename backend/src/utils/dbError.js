// Turns a raw database error into a plain message a person can act on.
function describeDbError(error) {
  const message = (error && error.message) || '';
  if (message.includes('does not exist')) {
    return (
      'The database tables are missing. Run the migrations first: ' +
      'in the backend folder, run "npm run migrate" (expect "Applied 001_familychat.sql"). ' +
      `Database error: ${message}`
    );
  }
  if (message.includes('ECONNREFUSED') || message.includes('connect')) {
    return (
      'Cannot reach the database. Check that PostgreSQL is running and that ' +
      'DATABASE_URL in backend/.env is correct. ' +
      `Database error: ${message}`
    );
  }
  if (message.includes('password authentication failed')) {
    return (
      'The database password was rejected. Check DATABASE_URL in backend/.env. ' +
      `Database error: ${message}`
    );
  }
  return `Database error: ${message}`;
}

module.exports = { describeDbError };
