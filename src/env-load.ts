import { loadEnvironment } from './local/environment';

// .env into process.env, before config.ts parses it — never in desktop mode,
// where the app supplies every setting — and the isolation check before any
// database or secret store is opened (ADR 1064, P1-1). Every process that
// imports config.ts comes through here first.
loadEnvironment();
