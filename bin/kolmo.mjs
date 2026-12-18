#!/usr/bin/env node
const command = process.argv[2];
if (!command || command === "--help" || command === "-h") {
  console.log("Usage: kolmo --help");
} else {
  console.error(`Unknown command "${command}". Run kolmo --help for usage.`);
  process.exitCode = 1;
}
