import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve("tests");
const files = readdirSync(root).filter((name) => /^test_.*\.mjs$/i.test(name)).map((name) => resolve(root, name));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
