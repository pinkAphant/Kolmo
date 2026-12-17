#!/usr/bin/env node
const command = process.argv[2];
if (command === "mcp") {
  const { startKolmoMcpServer } = await import("../dist/mcp-server.js");
  await startKolmoMcpServer();
} else if (!command || command === "--help" || command === "-h") {
  console.log("Run kolmo mcp to start the Kolmo MCP server over stdio.");
} else {
  console.error(`Unknown command "${command}". Run kolmo --help for usage.`);
  process.exitCode = 1;
}
