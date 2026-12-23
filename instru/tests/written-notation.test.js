import test from "node:test";
import assert from "node:assert/strict";

import { parseMuseScoreDocument } from "../src/musescore-parser.js";
import { layoutForLyrics, scoreOffsetForTick, scoreTimeForOffset, staffStepForNote, writtenAccidentals, writtenBeamGroups } from "../src/score-notation.js";

function element(tagName, content = [], attributes = {}) {
  const childNodes = Array.isArray(content) ? content : [];
  return {
    nodeType: 1,
    tagName,
    childNodes,
    textContent: typeof content === "string" ? content : "",
    getAttribute: (name) => attributes[name] ?? null,
    getElementsByTagName(name) {
      return childNodes.flatMap((child) => [
        ...(child.tagName === name ? [child] : []),
        ...child.getElementsByTagName(name),
      ]);
    },
  };
}

const e = element;
const chord = (duration, pitch, tpc, more = [], noteExtras = []) =>
  e("Chord", [e("durationType", duration), ...more, e("Note", [e("pitch", String(pitch)), e("tpc", String(tpc)), ...noteExtras])]);
const spanner = (type, markers) => e("Spanner", markers, { type });

test("keeps a pitched percussion singer playable while hiding unpitched drums", () => {
  const part = (id, group, instrument) => e("Part", [
    e("Staff", [e("StaffType", [], { group })], { id }),
    e("Instrument", [e("longName", "Percussion"), e("instrumentId", instrument)]),
  ]);
  const staff = (id, pitch) => e("Staff", [
    e("Measure", [e("voice", [chord("quarter", pitch, 14, [e("Lyrics", [e("text", "do")])])])]),
  ], { id });
  const score = e("museScore", [e("Score", [
    part("1", "pitched", "keyboard.piano"),
    part("2", "percussion", "drum.group.set"),
    staff("1", 60), staff("2", 38),
  ])]);
  const parsed = parseMuseScoreDocument(score);
  assert.deepEqual(parsed.parts.map((part) => part.isPercussion), [false, true]);
  assert.deepEqual(parsed.events.map((event) => event.partId), ["part-1"]);
  assert.deepEqual(parsed.lyrics.map((lyric) => lyric.partId), ["part-1"]);
  assert.equal(parsed.notation.notes.length, 2);
});

test("retains both written tie notes but plays the combined duration", () => {
  const score = e("museScore", [
    e("Score", [
      e("Division", "480"),
      e("Staff", [
        e("Measure", [e("voice", [
          e("Clef", [e("concertClefType", "G8vb"), e("isHeader", "1")]),
          e("KeySig", [e("concertKey", "2")]),
          e("TimeSig", [e("sigN", "3"), e("sigD", "4")]),
          e("Tempo", [e("tempo", "2")]),
          chord("quarter", 64, 18, [
            e("dots", "1"),
            spanner("Slur", [e("Slur"), e("next", [
              e("location", [e("measures", "1"), e("fractions", "1/2")]),
            ])]),
          ]),
          e("Rest", [e("durationType", "eighth")]),
          chord("quarter", 66, 20, [], [spanner("Tie", [e("Tie"), e("next")])]),
        ])]),
        e("Measure", [e("voice", [
          chord("half", 66, 20, [], [spanner("Tie", [e("prev")])]),
          chord("quarter", 64, 18, [spanner("Slur", [e("prev")])]),
        ])]),
      ], { id: "1" }),
    ]),
  ]);
  const parsed = parseMuseScoreDocument(score);
  assert.equal(parsed.parts[0].clef, "treble-8vb");
  assert.equal(parsed.measures[0].timeSignature, "3/4");
  assert.equal(parsed.measures[0].keySignature, 2);
  assert.equal(parsed.measures[1].startTick, 1440);
  assert.deepEqual(parsed.events.map((n) => [n.startTick, n.durationTicks]), [[0,720],[960,1440],[2400,480]]);
  assert.deepEqual(parsed.notation.notes.map((n) => [n.startTick, n.durationType]), [[0,"quarter"],[960,"quarter"],[1440,"half"],[2400,"quarter"]]);
  assert.deepEqual(parsed.notation.ties.map(({ from, to }) => [from,to]), [[1,2]]);
  assert.deepEqual(parsed.notation.slurs.map(({ from, to }) => [from,to]), [[0,3]]);
  assert.equal(parsed.notation.rests[0].startTick, 720);
  assert.equal(parsed.notation.notes[0].dots, 1);
  assert.equal(parsed.notation.marks[0].text, "120");
});

test("shows naturals and repeated accidentals according to the written key", () => {
  const pitches = [[66,20],[65,13],[65,13],[66,20],[66,20]];
  const notes = pitches.map(([midi,tpc],id) => ({ id, midi, tpc, measureIndex: id === 4 ? 1 : 0, voiceKey: "1:0" }));
  assert.deepEqual([...writtenAccidentals(notes,[{ keySignature: 2 }, { keySignature: null }],[])],[[1,"♮"],[3,"♯"]]);
});

test("groups continuous short notes and leaves a gap for a rest", () => {
  const notes = [0,120,360,480,600].map((startTick) => ({
    startTick, durationTicks: 120, durationType: "16th", measureIndex: 0, voiceKey: "1:0",
  }));
  assert.deepEqual(writtenBeamGroups(notes,[{ startTick: 0, timeSignature: "4/4" }],480)
    .map((group) => group.map((note) => note.startTick)), [[0,120],[480,600]]);
});

test("tenor clef raises the notation by one octave without changing the sounding MIDI note", () => {
  assert.equal(staffStepForNote(59, 19, "treble-8vb"), 4);
  assert.equal(staffStepForNote(59, 19, "treble"), -3);
});

test("makes room for dense lyrics locally and preserves seeking around a barline", () => {
  const score = {
    division: 480,
    duration: 4,
    tempoMap: [{ tick: 0, bpm: 120, seconds: 0 }],
    measures: [{ startTick: 0, keySignature: 2 }, { startTick: 480, timeSignature: "4/4" }],
  };
  const lyrics = [
    { startTick: 24, text: "bright", syllabic: "begin" },
    { startTick: 144, text: "er", syllabic: "end" },
  ];
  const layout = { ...score, lyricLayout: layoutForLyrics(score, lyrics) };
  assert.ok(scoreOffsetForTick(layout, 144) - scoreOffsetForTick(layout, 24) >= 31);
  assert.equal(scoreOffsetForTick(layout, 1020) - scoreOffsetForTick(layout, 540), 72);
  for (const tick of [0, 24, 96, 144, 420, 480, 960]) {
    assert.ok(Math.abs(scoreTimeForOffset(layout, scoreOffsetForTick(layout, tick)) - tick / 960) < 1e-8);
  }
  const insideHeader = scoreOffsetForTick(layout, 480, true) + 5;
  assert.equal(scoreTimeForOffset(layout, insideHeader), .5);
});
