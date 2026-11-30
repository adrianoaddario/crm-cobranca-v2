import { createApp } from './app.js';
import { openDb } from './db.js';

const db = openDb(process.env.CRM_DB ?? 'data/crm.db');
const port = Number(process.env.PORT ?? 3000);
createApp(db, { secure: process.env.CRM_SECURE_COOKIE === '1' }).listen(port, () => {
  console.log(`CRM de cobrança em http://localhost:${port}`);
});
