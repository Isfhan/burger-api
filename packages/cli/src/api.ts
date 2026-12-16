/**
 * Programmatic API for other burger-api tools (the MCP server). Same data
 * as `inspect --json`, `doctor --json` and the `dev` state files.
 */
export { buildInspectResult, type InspectResult } from './commands/inspect';
export { runChecks, type CheckResult } from './commands/doctor';
export { readDevLog, readDevState, type DevState } from './utils/dev-state';
