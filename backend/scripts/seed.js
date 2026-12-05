// Creates the first super user account, if no super user or admin exists
// yet. Leaves an existing super user or admin unchanged.
// The super user password comes only from SEED_ADMIN_PASSWORD — never hard-code it here.
// It needs at least 8 characters, with a letter and a number.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

async function main() {
  const password = process.env.SEED_ADMIN_PASSWORD || '';
  const pool = new Pool(
    process.env.DATABASE_URL
      ? {
          connectionString: process.env.DATABASE_URL,
          ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
        }
      : {
          host: process.env.DB_HOST || 'localhost',
          port: Number(process.env.DB_PORT || 5432),
          database: process.env.DB_NAME || 'familychat',
          user: process.env.DB_USER || 'postgres',
          password: process.env.DB_PASSWORD || '',
          ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
        }
  );
  try {
    const existing = await pool.query(
      "SELECT id FROM users WHERE role IN ('superuser', 'admin') LIMIT 1"
    );
    if (existing.rows[0]) {
      console.log('Super user account already exists. Seed left it unchanged.');
      return;
    }
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      console.error(
        'SEED_ADMIN_PASSWORD is missing or too weak. Run the seed with a password of ' +
          'at least 8 characters, with a letter and a number, for example:\n' +
          "  SEED_ADMIN_PASSWORD='YourPassword1' npm run seed"
      );
      process.exit(1);
    }
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO users (login, full_name, password_hash, role)
       VALUES ('admin', 'Admin', $1, 'superuser')`,
      [hash]
    );
    console.log('Super user account created with login "admin". Sign in and create member accounts.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
