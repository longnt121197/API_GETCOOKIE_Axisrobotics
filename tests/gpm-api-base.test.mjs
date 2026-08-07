import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_GPM_API_BASE,
  parseGpmApiPort,
  resolveGpmApiBase,
} from "../scripts/gpm-api-base.mjs";

test("parseGpmApiPort accepts valid ports and rejects malformed values", () => {
  assert.equal(parseGpmApiPort("19343\r\n"), 19_343);
  assert.equal(parseGpmApiPort("0"), null);
  assert.equal(parseGpmApiPort("65536"), null);
  assert.equal(parseGpmApiPort("not-a-port"), null);
});

test("resolveGpmApiBase prefers an explicit API URL", async () => {
  const result = await resolveGpmApiBase({
    configuredApiBase: "http://127.0.0.1:12345/",
    isExplicit: true,
    portFilePaths: ["ignored"],
    readTextFile: async () => "19343",
  });

  assert.deepEqual(result, {
    apiBase: "http://127.0.0.1:12345",
    source: "explicit",
  });
});

test("resolveGpmApiBase reads the active GPM port file", async () => {
  const result = await resolveGpmApiBase({
    portFilePaths: ["missing", "api_port.dat"],
    readTextFile: async (filePath) => {
      if (filePath === "missing") {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }
      return "19343\n";
    },
  });

  assert.deepEqual(result, {
    apiBase: "http://127.0.0.1:19343",
    portFilePath: "api_port.dat",
    source: "gpm_port_file",
  });
});

test("resolveGpmApiBase keeps the legacy fallback when no valid port file exists", async () => {
  const result = await resolveGpmApiBase({
    portFilePaths: ["api_port.dat"],
    readTextFile: async () => "invalid",
  });

  assert.deepEqual(result, {
    apiBase: DEFAULT_GPM_API_BASE,
    source: "fallback",
  });
});
