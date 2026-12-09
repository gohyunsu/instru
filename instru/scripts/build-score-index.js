import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { parseMuseScoreDocument } from "../src/musescore-parser.js";
import { scoreDisplayTitle } from "../src/score-titles.js";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDirectory, "..");
const scoreDirectory = join(root, "assets", "scores");
const manifestPath = join(scoreDirectory, "index.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const names = manifest.scores.map((score) => score.fileName);
if (new Set(names).size !== names.length ||
    names.some((name) => !/^[a-z0-9]+(?:-[a-z0-9]+)*\.mscz$/.test(name))) {
  throw new Error("Invalid or duplicate practice score selection");
}

function asElement(element) {
  return {
    ...element,
    nodeType: 1,
    childNodes: element.childNodes.map(asElement),
    getAttribute(name) {
      return Object.hasOwn(element.attributes, name) ? element.attributes[name] : null;
    },
    *getElementsByTagName(name) {
      for (const child of this.childNodes) {
        if (child.tagName === name) yield child;
        yield* child.getElementsByTagName(name);
      }
    },
  };
}

const process = spawn("pwsh", [
  "-NoProfile", "-File", join(scriptDirectory, "read-score-xml.ps1"),
  "-ScoreDirectory", join(root, "private", "scores"),
], { stdio: ["pipe", "pipe", "inherit"] });
const completion = new Promise((resolveExit, reject) => {
  process.on("error", reject);
  process.on("close", (code) => resolveExit(code));
});
const output = createInterface({ input: process.stdout, crlfDelay: Infinity });
process.stdin.end(names.join("\n") + "\n");
await mkdir(scoreDirectory, { recursive: true });

const scores = [];
for await (const line of output) {
  const fileName = names[scores.length];
  if (!fileName) throw new Error("Unexpected extra score from XML reader");
  const rootElement = asElement(JSON.parse(line));
  const document = {
    getElementsByTagName: (tag) => [...rootElement.getElementsByTagName(tag)],
  };
  const score = parseMuseScoreDocument(document, fileName);
  const slug = fileName.slice(0, -5);
  const name = scoreDisplayTitle(fileName, score.title);
  const publicFile = `${slug}.json`;
  const bytes = Buffer.from(JSON.stringify({ ...score, title: name }));
  await writeFile(join(scoreDirectory, publicFile), bytes);
  scores.push({
    name,
    fileName,
    path: `assets/scores/${publicFile}`,
    format: "json",
    size: bytes.length,
    ...(slug === "englishman-in-new-york" && score.arranger
      ? { credit: `Transcription: ${score.arranger}` }
      : {}),
  });
}

if (await completion !== 0 || scores.length !== names.length) {
  throw new Error("Practice score export did not complete");
}
scores.sort((left, right) => left.name.localeCompare(right.name, "ko"));
await writeFile(manifestPath, JSON.stringify({ scores }, null, 2) + "\n", "utf8");
console.log(`Exported ${scores.length} practice scores as browser data.`);
