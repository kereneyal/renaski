import { installNetworkGuard } from '../isolation/network-guard';
import { guardDrillDatabase } from './drill-identity';

/*
 * The first import of every drill that opens the database (ADR 1070, ADR 1077).
 * It runs before `config.ts` can fill an empty DATABASE_URL from an install's
 * db.json: the database must be proven disposable by the server itself
 * (drill-identity.ts), and nothing the drill does may leave this machine.
 */
installNetworkGuard();
guardDrillDatabase();
