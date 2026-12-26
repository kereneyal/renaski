import { guardDrillDatabase } from './drill-identity';

/*
 * The first import of a measurement script (churn, matrix, variance, the pack
 * dry run, the brief check): it writes rows and spends AI on purpose, so it
 * may reach the AI vendor, but only a database proven disposable by the server
 * itself, never an install's (ADR 1077, incident 2026-12-20). Load a copy of
 * the data into a database `npm run test:disposable -- create` made.
 */
guardDrillDatabase();
