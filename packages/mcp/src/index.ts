#!/usr/bin/env bun
/** `burger-api-mcp`: the BurgerAPI MCP server over stdio. */
import './stdout-guard';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server';

// One factory for both protocol eras: 2026-07-28 clients and 2025 clients
// (`initialize`) get the same tools.
serveStdio(() => createServer(process.cwd()));
