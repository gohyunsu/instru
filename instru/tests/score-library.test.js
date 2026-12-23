import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { scoreDisplayTitle, scoreMatchesSearch } from "../src/score-titles.js";
import { normalizeScoreParts } from "../src/score-part-names.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "assets/scores/index.json"), "utf8"));

test("public practice data and visible titles follow one convention", () => {
  for (const score of manifest.scores) {
    assert.match(score.fileName, /^[a-z0-9]+(?:-[a-z0-9]+)*\.(mscz|mscx)$/);
    assert.equal(score.path, `assets/scores/${score.fileName.replace(/\.msc[xz]$/, ".json")}`);
    assert.equal(score.format, "json");
    assert.equal(score.name, scoreDisplayTitle(score.fileName, score.name));
    assert.match(score.name, /^[\x20-\x7E]+$/);
    assert.equal(statSync(join(root, score.path)).size, score.size);
    const practice = JSON.parse(readFileSync(join(root, score.path), "utf8"));
    assert.equal(practice.title, score.name);
    assert.ok(practice.parts.length && practice.events.length && practice.measures.length);
  }
});

test("the library shows consistent voice names, order, and playable parts for every score", () => {
  const standard = ["Soprano", "Alto", "Tenor", "Baritone", "Bass"];
  const arrangements = new Map([
    ["candy.mscz", [...standard, "Percussion"]],
    ["disney-medley.mscz", ["Soprano 1", "Soprano 2", "Tenor", "Baritone", "Bass", "Percussion"]],
    ["heal-the-world.mscz", ["Solos", "Harmony", ...standard]],
    ["moana-medley.mscz", [...standard, "Percussion"]],
    ["mood-indigo.mscz", [...standard, "Soprano Saxophone"]],
    ["the-girl-from-ipanema.mscz", Array.from({ length: 6 }, (_, index) => `Voice ${index + 1}`)],
  ]);
  for (const entry of manifest.scores) {
    const score = JSON.parse(readFileSync(join(root, entry.path), "utf8"));
    const parts = normalizeScoreParts(
      score.parts.filter((part) => !part.isPercussion && !part.notationOnly), score.sourceName,
    );
    assert.deepEqual(parts.map((part) => part.name), arrangements.get(entry.fileName) ?? standard, entry.name);
    assert.deepEqual(new Set(parts.map((part) => part.id)), new Set(score.events.map((event) => event.partId)), entry.name);
  }
});

test("English titles and Korean song names find the same stored scores", () => {
  const cases = [
    ["아틀란티스 소녀", "Atlantis Princess"],
    ["아틀란티스소녀", "Atlantis Princess"],
    ["덤디덤디", "DUMDi DUMDi"],
    ["봄날", "Spring Day"],
    ["신호등", "Traffic Light"],
    ["무드 인디고", "Mood Indigo"],
    ["치즈", "Mood Indigo"],
    ["TRAFFIC LIGHT", "Traffic Light"],
    ["springday", "Spring Day"],
    ["잉글리시맨 인 뉴욕", "Englishman in New York"],
    ["모아나", "Moana Medley"],
    ["MOANA MEDLEY", "Moana Medley"],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(
      manifest.scores.filter((score) => scoreMatchesSearch(score, query)).map((score) => score.name),
      [expected],
      query,
    );
  }
  assert.deepEqual(
    manifest.scores.filter((score) => scoreMatchesSearch(score, "없는 노래")),
    [],
  );
});
