#!/usr/bin/env node
/** Creates LoyaltySync's own database on the shared Postgres if it does not exist yet (container start-up). */
const { PrismaClient } = require('@prisma/client');
(async () => {
  const url = new URL(process.env.LS_DATABASE_URL);
  const db = url.pathname.slice(1);
  if (!/^[A-Za-z0-9_]+$/.test(db)) throw new Error('unexpected database name');
  url.pathname = '/postgres';
  const p = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const rows = await p.$queryRawUnsafe(`SELECT 1 FROM pg_database WHERE datname = '${db}'`);
  if (!rows.length) {
    await p.$executeRawUnsafe(`CREATE DATABASE "${db}"`);
    console.log(`created database ${db}`);
  }
  await p.$disconnect();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
