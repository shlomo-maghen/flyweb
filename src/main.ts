import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './db.ts';
import { configFromEnv, makeChat } from './llm.ts';
import { consoleLog } from './log.ts';
import { createApp } from './server.ts';

const env = process.env;
const dbPath = env.DB_PATH || 'data/flyweb.db';
mkdirSync(dirname(dbPath), { recursive: true });

const llm = configFromEnv(env);
const port = Number(env.PORT) || 3000;
const host = env.HOST || '127.0.0.1';

createApp({ db: openDb(dbPath), chat: makeChat(llm, consoleLog), log: consoleLog }).listen(port, host, () => {
  console.log('flyweb: http://' + (host === '0.0.0.0' ? 'localhost' : host) + ':' + port);
  console.log('LLM: ' + llm.model + ' at ' + llm.baseUrl);
});
