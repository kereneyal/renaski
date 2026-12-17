// Loaded before every test file by `npm test` and `npm run test:changed`
// (`--import`): isolation on, the memory secret store, and no database but a
// declared test one (src/test-isolation.ts). A process the test runner starts
// is isolated without it too; this makes the refusal come first, and once.
//
// Plain JavaScript: a worker thread inherits this `--import` without tsx's
// loader. Workers inherit the environment the main thread set here, and the
// application's own guard (test-isolation.ts) still holds inside them.
import { isMainThread } from 'node:worker_threads';

if (isMainThread) await import('./test-isolation-enforce.ts');
