import { readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

export const DEFAULT_GPM_API_BASE = "http://127.0.0.1:19995";

export function parseGpmApiPort(value) {
  const normalizedValue = String(value ?? "").trim();
  if (!/^\d+$/u.test(normalizedValue)) {
    return null;
  }

  const port = Number.parseInt(normalizedValue, 10);
  return port >= 1 && port <= 65_535 ? port : null;
}

export function getGpmApiPortFilePaths(env = process.env) {
  const paths = [];
  if (env.LOCALAPPDATA) {
    paths.push(join(env.LOCALAPPDATA, "Programs", "GPMLogin", "api_port.dat"));
  }

  if (env.USERPROFILE) {
    const fallbackPath = join(env.USERPROFILE, "AppData", "Local", "Programs", "GPMLogin", "api_port.dat");
    if (!paths.includes(fallbackPath)) {
      paths.push(fallbackPath);
    }
  }

  return paths;
}

export async function resolveGpmApiBase({
  configuredApiBase = DEFAULT_GPM_API_BASE,
  isExplicit = false,
  portFilePaths = getGpmApiPortFilePaths(),
  readTextFile = (filePath) => readFile(filePath, "utf8"),
} = {}) {
  const normalizedConfiguredBase = configuredApiBase.replace(/\/$/u, "");
  if (isExplicit) {
    return {
      apiBase: normalizedConfiguredBase,
      source: "explicit",
    };
  }

  for (const portFilePath of portFilePaths) {
    try {
      const port = parseGpmApiPort(await readTextFile(portFilePath));
      if (port) {
        return {
          apiBase: `http://127.0.0.1:${port}`,
          portFilePath,
          source: "gpm_port_file",
        };
      }
    } catch {
      // GPM may be installed elsewhere. Fall back to the configured legacy endpoint.
    }
  }

  return {
    apiBase: normalizedConfiguredBase,
    source: "fallback",
  };
}
