// Loads ./.env before anything else reads process.env. Done here, not with Node's --env-file flag, so that
// `npm run dev` works on every Node version the project supports. Real environment variables always win.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "./env.ts";

try {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
  for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(file, "utf8")))) if (!(k in process.env)) process.env[k] = v;
} catch {
  /* no .env file: rely on the real environment */
}
