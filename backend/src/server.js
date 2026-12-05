// Starts the API: npm start  (or "npm run dev" to restart automatically when a file changes)
const { config, assertConfig } = require('./config');
const { pool } = require('./db');
const { createApp } = require('./app');
const { describeDbError } = require('./utils/dbError');
const { purgeOldMessages } = require('./utils/settings');

// Message retention (System settings): purge messages older than the
// retention period on startup and every 24 hours. "Forever" disables it.
async function runRetentionPurge() {
  try {
    const removed = await purgeOldMessages();
    if (removed > 0) console.log(`Retention purge removed ${removed} old message(s).`);
  } catch (error) {
    console.error(`Retention purge failed: ${error.message}`);
  }
}

async function start() {
  assertConfig();

  // Fail early with a clear message when the database is not ready.
  try {
    await pool.query('SELECT 1 FROM users LIMIT 1');
    await pool.query('SELECT 1 FROM conversations LIMIT 1');
    await pool.query('SELECT 1 FROM messages LIMIT 1');
  } catch (error) {
    throw new Error(describeDbError(error));
  }

  const app = createApp();
  void runRetentionPurge();
  const purgeTimer = setInterval(() => void runRetentionPurge(), 24 * 60 * 60 * 1000);
  if (typeof purgeTimer.unref === 'function') purgeTimer.unref();
  app.listen(config.port, (error) => {
    if (error) {
      const busy = error.code === 'EADDRINUSE';
      console.error(
        busy
          ? `Port ${config.port} is already in use. Close the other backend terminal or change PORT in backend/.env`
          : error.message
      );
      process.exit(1);
    }
    console.log(`Re-Stone Chat API is running at http://localhost:${config.port}/api`);
    console.log(`Allowed frontend address: ${config.frontendUrl}`);
  });
}

start().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
