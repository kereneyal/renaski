import { installNetworkGuard } from './network-guard';

// Imported first by the route smoke (ADR 1077): the guard must be in place
// before any module keeps its own reference to child_process or fetch
// (ai-runtime.ts promisifies execFile when it loads).
installNetworkGuard();
