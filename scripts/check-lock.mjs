import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
for (const [path, dep] of Object.entries(lock.packages)) {
  if (path && (!dep.resolved?.startsWith("https://registry.npmjs.org/") ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dep.integrity))) {
    throw new Error("Expected a registry URL and SHA-512 integrity for " + path);
  }
}
