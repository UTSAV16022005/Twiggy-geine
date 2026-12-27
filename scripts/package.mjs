import {
  globSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { zipSync, unzipSync } from "fflate";
import assert from "node:assert/strict";

import { posix } from "node:path";
import { checkReadme } from "../eval/readme.ts";

checkReadme();
const files = {};
const includes = [
  ".dockerignore",
  ".env.example",
  ".github/workflows/verify.yml",
  ".gitignore",
  "ARCHITECTURE.md",
  "WALKTHROUGH.md",
  "Dockerfile",
  "vercel.ts",
  "README.md",
  "compose.yaml",
  "compose.public.yaml",
  "Caddyfile",
  "eval/README.md",
  "eval/reports/llm-qwen.json",
  "eval/reports/llm-openai.json",
  "eval/reports/qwen-before-ranking.json",
  "package.json",
  "package-lock.json",
  "playwright.config.ts",
  "tsconfig.json",
  "src/*.ts",
  "src/agent/*.ts",
  "src/agent/memory-weights.json",
  "local-model/train-memory.py",
  "tests/*.test.ts",
  "scripts/*.mjs",
  "eval/*.ts",
  "eval/reports/baseline.json",
  "eval/reports/challenge-baseline.json",
  "eval/reports/results.json",
  "eval/reports/flexibility.json",
  "eval/reports/blind-rules-before.json",
  "eval/reports/blind-qwen-before.json",
  "eval/reports/blind-rules.json",
  "eval/reports/blind-qwen.json",
  "eval/reports/stage14-rules.json",
  "eval/reports/stage14-qwen.json",
  "eval/reports/stage16-rules.json",
  "eval/reports/stage16-qwen.json",
  "eval/reports/stage17-rules.json",
  "eval/reports/stage17-qwen.json",
  "eval/reports/stage18-rules.json",
  "eval/reports/stage19-rules.json",
  "eval/reports/stage19-qwen.json",
  "eval/reports/stage20-rules.json",
  "eval/reports/stage20-qwen.json",
  "eval/reports/stage22-rules.json",
  "eval/reports/stage22-qwen.json",
  "eval/reports/stage23-first-rules.json",
  "eval/reports/stage23-first-qwen.json",
  "eval/reports/stage23-replay-rules.json",
  "eval/reports/stage23-replay-qwen.json",
  "eval/reports/stress.json",
  "eval/reports/stress-stage8.json",
  "eval/reports/stress-stage9.json",
  "eval/reports/stress-stage10.json",
  "eval/reports/stress-stage11.json",
  "eval/reports/flexibility-before.json",
  "e2e/*.ts",
  "web/*.tsx",
  "web/*.ts",
  "web/*.css",
  "web/tsconfig.json",
  "web/index.html",
  "web/public/doodles.svg",
  "web/public/genie.svg",
  "web/public/menu.png",
  "web/public/maps/*.json",
  "web/public/maps/Leaflet-LICENSE.txt",
  "local-model/*.mjs",
  "local-model/package.json",
  "local-model/package-lock.json",
];
for (const pattern of includes) {
  const matches = globSync(pattern);
  assert.ok(matches.length, "Missing " + pattern);
  for (const file of matches) {
    assert.ok(lstatSync(file).isFile());
    files[file.replaceAll("\\", "/")] = readFileSync(file);
  }
}
// Never package a developer's environment, even if optional settings were added.
files["local-model/qwen.env"] = Buffer.from(
  "LOCAL_MODEL=qwen\nLLM_PROVIDER=qwen\n",
);
// Catch local documentation references that would break after extraction.
const paths = Object.keys(files).sort();
for (const path of paths.filter((name) => name.endsWith(".md"))) {
  for (const [, link] of files[path]
    .toString("utf8")
    .matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = link.split("#")[0];
    if (!target || /^https?:\/\//i.test(target)) continue;
    const name = posix.join(posix.dirname(path), target);
    assert.ok(
      paths.includes(name) || paths.some((p) => p.startsWith(name + "/")),
      path + " refers to missing " + name,
    );
  }
}
// Ensure identical source files give repeatable archives on this platform.
const bytes = zipSync(Object.fromEntries(paths.map((p) => [p, files[p]])), {
  level: 6,
  mtime: new Date(2000, 0, 1),
});
const restored = unzipSync(bytes);
for (const [name, original] of Object.entries(files)) {
  assert.ok(
    Buffer.from(restored[name]).equals(original),
    "Invalid archive entry " + name,
  );
}
mkdirSync("release", { recursive: true });
writeFileSync("release/twiggy-genie.zip", bytes);
console.log(
  "Verified",
  Object.keys(files).length,
  "files in release/twiggy-genie.zip",
);
