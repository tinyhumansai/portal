#!/usr/bin/env node
/**
 * The `portal` executable. Everything it does lives in `program.ts`, so the
 * same commands run in-process under test.
 */
import { run } from "./program.js";

process.exitCode = await run(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
});
