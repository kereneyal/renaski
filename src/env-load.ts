import { loadEnvironment } from './local/environment';
import { armMasterKey, SEALED_STORE } from './secrets/master-key';
import { enforceTestIsolation, testIsolationActive } from './test-isolation';

// .env into process.env, before config.ts parses it — never in desktop mode,
// where the app supplies every setting — and the isolation check before any
// database or secret store is opened (ADR 1064, P1-1). Every process that
// imports config.ts comes through here first.
// Under test isolation, first: the memory store and a declared test database only, and no `.env` below.
if (testIsolationActive(process.env)) enforceTestIsolation(process.env);
loadEnvironment();
// A Windows desktop profile's key comes over IPC; listening starts before any other listener on the channel.
if (process.env.APPLYPACK_SECRET_STORE === SEALED_STORE) armMasterKey();
