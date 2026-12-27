import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../data/", import.meta.url);
const path = fileURLToPath(new URL("qwen2.5-0.5b-instruct-q4_k_m.gguf", root));
const url =
  "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf";
const expected =
  "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db";
async function digest(name) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(name)) hash.update(chunk);
  return hash.digest("hex");
}
await mkdir(root, { recursive: true });
const existing = await digest(path).catch((e) => {
  if (e.code !== "ENOENT") throw e;
  return null;
});
if (existing && existing !== expected)
  throw new Error("Existing file does not match the expected model checksum.");
if (!existing) {
  const tmp = path + "." + process.pid + ".part";
  try {
    console.log("Downloading Qwen2.5 0.5B Instruct (491 MB)...");
    const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
    if (response.status !== 200 || !response.body)
      throw new Error("Model download HTTP " + response.status);
    await pipeline(response.body, createWriteStream(tmp, { flags: "wx" }));
    if ((await digest(tmp)) !== expected)
      throw new Error("Model checksum mismatch.");
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}
console.log("Model verified.");
