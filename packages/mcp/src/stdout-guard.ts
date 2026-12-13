/**
 * stdout carries MCP messages only. Imported first, so anything the shared
 * CLI code prints goes to stderr instead of breaking the protocol.
 */
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;
