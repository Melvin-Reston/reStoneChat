// Configuration from backend/.env. Fails early when a required value is missing.
require('dotenv').config();
const path = require('node:path');

function dbConfig() {
  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    };
  }
  return {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'familychat',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  };
}

const config = {
  port: Number(process.env.PORT || 3001),
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:4200',
  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  timezone: process.env.APP_TIMEZONE || 'Asia/Manila',
  uploadsDir: path.join(__dirname, '..', 'uploads'),
  // Permanent photo storage (Cloudinary, free tier). When both values are
  // set, new photos are uploaded to Cloudinary and the message stores the
  // Cloudinary URL, so redeploys can no longer wipe them. When either is
  // missing, photos fall back to the local disk as before. Neither value
  // is a secret: the upload uses an unsigned upload preset, so no API
  // key or API secret is needed anywhere.
  // CLOUDINARY_API_BASE is only for tests (point it at a local stub).
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    uploadPreset: process.env.CLOUDINARY_UPLOAD_PRESET || '',
    apiBase: process.env.CLOUDINARY_API_BASE || 'https://api.cloudinary.com',
  },
  db: dbConfig(),
};

function assertConfig() {
  if (!config.jwtSecret) {
    throw new Error(
      'JWT_SECRET is missing. Set it in backend/.env (see backend/.env.example). ' +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    );
  }
}

module.exports = { config, assertConfig };
