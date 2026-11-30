/** Creates (once) and migrates the integration database: benefitsync_test on the local Postgres. */
const { execSync } = require('child_process');
const path = require('path');
module.exports = async () => {
  require('./env.js');
  const url = new URL(process.env.BS_DATABASE_URL);
  const db = url.pathname.slice(1);
  const admin = new URL(url.toString());
  admin.pathname = '/postgres';
  const { PrismaClient } = require('@prisma/client');
  const p = new PrismaClient({ datasources: { db: { url: admin.toString() } } });
  const exists = await p.$queryRawUnsafe(`SELECT 1 FROM pg_database WHERE datname = '${db.replace(/'/g, '')}'`);
  if (!exists.length) await p.$executeRawUnsafe(`CREATE DATABASE "${db.replace(/"/g, '')}"`);
  await p.$disconnect();
  execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: { ...process.env }, stdio: 'ignore' });
};
