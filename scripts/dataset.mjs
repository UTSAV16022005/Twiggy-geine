import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";

const url =
  "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip";
const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
if (!response.ok)
  throw new Error("Dataset download failed: " + response.status);
const archive = new Uint8Array(await response.arrayBuffer());
if (
  createHash("sha256").update(archive).digest("hex") !==
  "c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f"
) {
  throw new Error(
    "Unexpected dataset checksum. Check the release before importing.",
  );
}
const files = unzipSync(archive);
await mkdir("data", { recursive: true });
for (const name of ["restaurants", "dishes", "intents"]) {
  const contents = files["twiggy_genie_v1/" + name + ".json"];
  if (!contents) throw new Error("Missing " + name);
  await writeFile("data/" + name + ".json", contents);
  console.log(name, JSON.parse(new TextDecoder().decode(contents)).length);
}
