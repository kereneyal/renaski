import { AI_KEY_ENV_VARS } from '../ai-keys';

/*
 * The first-run drill's second import, after the database guard: no AI key
 * reaches the run, whatever the shell holds, before any module reads one.
 * The drill is the first run with nothing set up.
 */
for (const name of Object.values(AI_KEY_ENV_VARS)) delete process.env[name];
