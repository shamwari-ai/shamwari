#!/usr/bin/env node
/**
 * Validate Shamwari plugin manifests, MCP configs, and the skills package.
 *
 * Checks JSON syntax, required fields, the seven official MCP URLs, and that
 * every path a manifest names exists. Live HTTP is out of scope: CI should
 * stay deterministic if an endpoint is briefly unreachable.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const OFFICIAL_SERVERS = {
  kweli: "https://kweli.mukoko.com/mcp",
  "mukoko-news": "https://news.mukoko.com/mcp",
  "mukoko-weather": "https://weather.mukoko.com/mcp",
  "mukoko-events": "https://events.mukoko.com/mcp",
  mzizi: "https://mcp.mzizi.dev/mcp",
  "shamwari-docs": "https://docs.shamwari.ai/mcp",
  "shamwari-github": "https://github.shamwari.ai/mcp",
};

const CURSOR_NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const SKILL_NAME = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

const errors = [];

function fail(message) {
  errors.push(message);
}

function readJson(relPath) {
  const abs = join(ROOT, relPath);
  let text;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    fail(`${relPath}: missing`);
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`${relPath}: invalid JSON (${err.message})`);
    return null;
  }
}

function exists(relPath) {
  try {
    statSync(join(ROOT, relPath));
    return true;
  } catch {
    return false;
  }
}

function assertRelativePath(relPath, fromFile, value) {
  if (typeof value !== "string" || value.length === 0) {
    fail(`${fromFile}: ${relPath} must be a non-empty relative path`);
    return;
  }
  if (value.startsWith("/") || value.includes("..")) {
    fail(`${fromFile}: ${relPath} must stay inside the plugin root`);
    return;
  }
  const cleaned = value.replace(/^\.\//, "").replace(/\/$/, "");
  if (!exists(cleaned)) {
    fail(`${fromFile}: ${relPath} points at missing path ${value}`);
  }
}

function checkMcpServers(relPath, expectedType) {
  const doc = readJson(relPath);
  if (!doc) return;
  const servers = doc.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    fail(`${relPath}: mcpServers must be an object`);
    return;
  }
  const names = Object.keys(servers).sort();
  const expected = Object.keys(OFFICIAL_SERVERS).sort();
  if (names.join(",") !== expected.join(",")) {
    fail(
      `${relPath}: expected servers ${expected.join(", ")}; got ${names.join(", ") || "(none)"}`,
    );
  }
  for (const [name, url] of Object.entries(OFFICIAL_SERVERS)) {
    const entry = servers[name];
    if (!entry || typeof entry !== "object") {
      fail(`${relPath}: missing server ${name}`);
      continue;
    }
    if (entry.url !== url) {
      fail(`${relPath}: ${name} url must be ${url}`);
    }
    if (typeof entry.url !== "string" || !entry.url.startsWith("https://")) {
      fail(`${relPath}: ${name} url must be an https URL`);
    }
    if (expectedType && entry.type !== expectedType) {
      fail(`${relPath}: ${name} type must be ${expectedType}`);
    }
    if (entry.command || entry.args || entry.headers) {
      fail(
        `${relPath}: ${name} must be a remote URL server with no local command or headers`,
      );
    }
  }
}

function checkCursorPlugin() {
  const rel = ".cursor-plugin/plugin.json";
  const doc = readJson(rel);
  if (!doc) return;
  if (typeof doc.name !== "string" || !CURSOR_NAME.test(doc.name)) {
    fail(`${rel}: name must be lowercase kebab-case`);
  }
  for (const field of [
    "description",
    "version",
    "license",
    "homepage",
    "repository",
  ]) {
    if (typeof doc[field] !== "string" || doc[field].length === 0) {
      fail(`${rel}: missing ${field}`);
    }
  }
  if (!doc.author || typeof doc.author.name !== "string") {
    fail(`${rel}: author.name is required`);
  }
  if (doc.skills !== "./skills/" && doc.skills !== "./skills") {
    fail(`${rel}: skills must point at ./skills/`);
  } else {
    assertRelativePath("skills", rel, doc.skills);
  }
  if (doc.mcpServers !== "./mcp.json") {
    fail(`${rel}: mcpServers must point at ./mcp.json`);
  } else {
    assertRelativePath("mcpServers", rel, doc.mcpServers);
  }
  if (doc.logo) assertRelativePath("logo", rel, doc.logo);
}

function checkClaudePlugin() {
  const rel = ".claude-plugin/plugin.json";
  const doc = readJson(rel);
  if (!doc) return;
  if (typeof doc.name !== "string" || !CURSOR_NAME.test(doc.name)) {
    fail(`${rel}: name must be lowercase kebab-case`);
  }
  for (const field of ["description", "version", "license"]) {
    if (typeof doc[field] !== "string" || doc[field].length === 0) {
      fail(`${rel}: missing ${field}`);
    }
  }
  if (doc.skills !== "./skills/" && doc.skills !== "./skills") {
    fail(`${rel}: skills must point at ./skills/`);
  } else {
    assertRelativePath("skills", rel, doc.skills);
  }
  if (doc.mcpServers !== "./.claude-plugin/mcp.json") {
    fail(`${rel}: mcpServers must point at ./.claude-plugin/mcp.json`);
  } else {
    assertRelativePath("mcpServers", rel, doc.mcpServers);
  }
}

function checkMarketplace(relPath) {
  const doc = readJson(relPath);
  if (!doc) return;
  if (typeof doc.name !== "string" || doc.name.length === 0) {
    fail(`${relPath}: name is required`);
  }
  if (!doc.owner || typeof doc.owner.name !== "string") {
    fail(`${relPath}: owner.name is required`);
  }
  if (!Array.isArray(doc.plugins) || doc.plugins.length === 0) {
    fail(`${relPath}: plugins must be a non-empty array`);
    return;
  }
  for (const plugin of doc.plugins) {
    if (!plugin || plugin.name !== "shamwari") {
      fail(`${relPath}: each plugin entry must be named shamwari`);
    }
    if (plugin.source !== "./" && plugin.source !== ".") {
      fail(`${relPath}: plugin source must be the repository root`);
    }
  }
}

function checkRootPlugin() {
  const rel = "plugin.json";
  const doc = readJson(rel);
  if (!doc) return;
  if (doc.name !== "shamwari") fail(`${rel}: name must be shamwari`);
  if (typeof doc.version !== "string") fail(`${rel}: version is required`);
}

function parseFrontmatter(text) {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return null;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return null;
  const block = text.slice(4, end);
  const fields = {};
  for (const line of block.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (match) fields[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  return fields;
}

function checkSkillsPackage() {
  if (!exists("skills") || !statSync(join(ROOT, "skills")).isDirectory()) {
    fail("skills/: directory is required");
    return;
  }
  const pkg = readJson("skills/package.json");
  const index = readJson("skills/index.json");
  if (pkg) {
    if (pkg.name !== "@shamwari/skills") {
      fail("skills/package.json: name must be @shamwari/skills");
    }
    if (typeof pkg.version !== "string") {
      fail("skills/package.json: version is required");
    }
  }
  if (index) {
    if (index.name !== "@shamwari/skills") {
      fail("skills/index.json: name must be @shamwari/skills");
    }
    if (pkg && index.version !== pkg.version) {
      fail("skills/index.json: version must match skills/package.json");
    }
    if (!Array.isArray(index.skills)) {
      fail("skills/index.json: skills must be an array");
    }
  }

  const listed = new Map();
  if (index && Array.isArray(index.skills)) {
    for (const entry of index.skills) {
      if (
        !entry ||
        typeof entry.name !== "string" ||
        typeof entry.file !== "string"
      ) {
        fail("skills/index.json: each skill needs name and file");
        continue;
      }
      listed.set(entry.name, entry.file);
      if (
        !exists(join("skills", entry.file.replace(/^skills\//, ""))) &&
        !exists(entry.file)
      ) {
        fail(`skills/index.json: ${entry.name} file ${entry.file} is missing`);
      }
    }
  }

  const discovered = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    const dir = join(ROOT, "skills", name);
    if (!statSync(dir).isDirectory()) continue;
    const skillFile = join(dir, "SKILL.md");
    try {
      statSync(skillFile);
    } catch {
      continue;
    }
    discovered.push(name);
    const fields = parseFrontmatter(readFileSync(skillFile, "utf8"));
    const rel = relative(ROOT, skillFile);
    if (!fields) {
      fail(`${rel}: missing YAML frontmatter`);
      continue;
    }
    if (!fields.name) fail(`${rel}: frontmatter name is required`);
    else if (fields.name !== name)
      fail(`${rel}: name must match the folder (${name})`);
    else if (!SKILL_NAME.test(fields.name) || fields.name.length > 64) {
      fail(
        `${rel}: name must be 1-64 chars of lowercase letters, digits, and hyphens`,
      );
    }
    if (!fields.description || !fields.description.trim()) {
      fail(`${rel}: frontmatter description is required`);
    }
    if (index && Array.isArray(index.skills) && !listed.has(name)) {
      fail(`skills/index.json: missing discovered skill ${name}`);
    }
  }

  if (index && Array.isArray(index.skills)) {
    for (const name of listed.keys()) {
      if (!discovered.includes(name)) {
        fail(
          `skills/index.json: lists ${name} but skills/${name}/SKILL.md is missing`,
        );
      }
    }
  }
}

function checkGraftConfigUntouched() {
  const doc = readJson(".mcp.json");
  if (!doc) return;
  if (!doc.mcpServers || !doc.mcpServers.graft) {
    fail(".mcp.json: Graft contributor config must stay in place");
  }
}

checkCursorPlugin();
checkClaudePlugin();
checkMarketplace(".cursor-plugin/marketplace.json");
checkMarketplace(".claude-plugin/marketplace.json");
checkRootPlugin();
checkMcpServers("mcp.json", "streamable-http");
checkMcpServers(".claude-plugin/mcp.json", "http");
checkSkillsPackage();
checkGraftConfigUntouched();

if (errors.length) {
  for (const error of errors) console.error(`error: ${error}`);
  console.error(`\n${errors.length} plugin validation error(s)`);
  process.exit(1);
}

console.log("plugin manifests, MCP configs, and skills package are valid");
