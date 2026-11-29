import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const forbiddenApis: Array<{ name: string; pattern: RegExp }> = [
  {
    name: "browser or native storage",
    pattern:
      /\b(?:localStorage|sessionStorage|indexedDB|IDBDatabase|AsyncStorage|UserDefaults|SharedPreferences|Keychain|cookieStore|localforage)\b/,
  },
  { name: "document.cookie", pattern: /\bdocument\s*(?:\?\.)?\s*\.\s*cookie\b/ },
  {
    name: "browser cache or file storage",
    pattern:
      /\b(?:caches|navigator\s*(?:\?\.)?\s*\.\s*storage|showSaveFilePicker|FileSystemWritableFileStream)\b/,
  },
  {
    name: "runtime filesystem persistence",
    pattern: /\b(?:Deno\s*\.\s*(?:writeFile|writeTextFile)|Bun\s*\.\s*write)\s*\(/,
  },
  {
    name: "filesystem module",
    pattern:
      /\b(?:from\s*|import\s*\(|require\s*\()\s*["'](?:node:)?fs(?:\/promises)?["']/,
  },
  {
    name: "filesystem persistence",
    pattern:
      /\b(?:fs|filesystem)\s*(?:\?\.)?\s*\.\s*(?:(?:promises|default)\s*(?:\?\.)?\s*\.\s*)?(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\s*\(/,
  },
  {
    name: "imported filesystem persistence",
    pattern:
      /\bimport\s*\{[^}]*\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\b[^}]*\}\s*from\s*["'](?:node:)?fs(?:\/promises)?["']/,
  },
];

function findForbiddenApi(source: string): string | undefined {
  return forbiddenApis.find(({ pattern }) => pattern.test(source))?.name;
}

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (["test", "tests", "__tests__"].includes(entry.name)) return [];
        return sourceFiles(path);
      }
      if (
        !entry.isFile() ||
        !/\.(?:[cm]?[jt]sx?)$/.test(entry.name) ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
      ) {
        return [];
      }
      return [path];
    }),
  );
  return files.flat();
}

describe("production privacy policy", () => {
  it("rejects forbidden persistence APIs in production source", async () => {
    const sourceDirectory = join(dirname(fileURLToPath(import.meta.url)), "../src");
    const files = await sourceFiles(sourceDirectory);
    const violations = (
      await Promise.all(
        files.map(async (path) => {
          const violation = findForbiddenApi(await readFile(path, "utf8"));
          return violation === undefined ? undefined : `${path}: ${violation}`;
        }),
      )
    ).filter((violation): violation is string => violation !== undefined);

    expect(violations).toEqual([]);
  });

  it("detects planted forbidden API snippets", () => {
    const plantedSnippets = [
      'localStorage.getItem("accountId")',
      'sessionStorage.setItem("state", value)',
      'indexedDB.open("state")',
      'navigator.storage.persist()',
      'caches.open("state")',
      "showSaveFilePicker()",
      'Deno.writeTextFile("state.json", value)',
      'Bun.write("state.json", value)',
      "UserDefaults.standard.set(value, forKey: key)",
      "SharedPreferences.Editor editor",
      "cookieStore.set(cookie)",
      "document.cookie = account",
      'fs.writeFileSync("account.json", account)',
      'import { writeFile } from "node:fs/promises"',
      'import * as files from "node:fs"',
      'const files = await import("node:fs/promises")',
      'const files = require("fs")',
    ];

    for (const snippet of plantedSnippets) {
      expect(findForbiddenApi(snippet)).toBeDefined();
    }
    expect(findForbiddenApi('fetch("https://example.test/ingest", { method: "POST" })')).toBeUndefined();
  });
});
