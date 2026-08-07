import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";

function getAppBaseDir() {
  const execDir = dirname(process.execPath);
  const entryDir = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd();

  return process.argv0 && process.argv0.toLowerCase().includes("node")
    ? process.cwd()
    : execDir || entryDir;
}

function resolveConfigPath(filePath) {
  return isAbsolute(filePath) ? filePath : join(getAppBaseDir(), filePath);
}

function findOptionValue(argv, flagName) {
  const index = argv.indexOf(flagName);
  if (index === -1) {
    return "";
  }

  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : "";
}

function unquoteEnvValue(value) {
  const trimmedValue = value.trim();
  const firstChar = trimmedValue[0];
  const lastChar = trimmedValue[trimmedValue.length - 1];

  if ((firstChar === '"' && lastChar === '"') || (firstChar === "'" && lastChar === "'")) {
    const innerValue = trimmedValue.slice(1, -1);
    return firstChar === '"'
      ? innerValue
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
      : innerValue;
  }

  return trimmedValue;
}

function parseEnvConfig(content, filePath) {
  const entries = [];
  const lines = content.replace(/^\uFEFF/u, "").split(/\r?\n/u);

  lines.forEach((rawLine, lineIndex) => {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      return;
    }

    if (line.startsWith("export ")) {
      line = line.slice("export ".length).trim();
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      throw new Error(`Invalid ENV line ${lineIndex + 1} in ${filePath}: missing '='`);
    }

    const key = line.slice(0, separatorIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      throw new Error(`Invalid ENV key '${key}' on line ${lineIndex + 1} in ${filePath}`);
    }

    entries.push({
      key,
      value: unquoteEnvValue(line.slice(separatorIndex + 1)),
    });
  });

  return entries;
}

export async function loadEnvConfig({ argv, defaultFileName }) {
  const explicitFilePath = findOptionValue(argv, "--env-file") || process.env.AXIS_ENV_FILE || "";
  const configPath = resolveConfigPath(explicitFilePath || defaultFileName);
  const isExplicit = Boolean(explicitFilePath);

  let content;
  try {
    content = await readFile(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT" && !isExplicit) {
      return {
        keys: [],
        loaded: false,
        path: configPath,
      };
    }

    throw error;
  }

  const entries = parseEnvConfig(content, configPath);
  const loadedKeys = [];

  for (const { key, value } of entries) {
    process.env[key] = value;
    loadedKeys.push(key);
  }

  return {
    keys: loadedKeys,
    loaded: true,
    path: configPath,
  };
}
