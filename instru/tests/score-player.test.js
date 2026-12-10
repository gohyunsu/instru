import test from "node:test";
import assert from "node:assert/strict";

import {
  decibelsToGain,
  MAX_PART_DECIBELS,
  MuseScorePlayer,
  playbackEnvelope,
  playbackPhrasing,
  previewEventsAt,
  SCORE_MASTER_GAIN,
} from "../src/score-player.js";

globalThis.window = {
  clearInterval,
  setInterval,
};

const score = {
  duration: 8,
  parts: [
    { id: "soprano", name: "Soprano" },
    { id: "bass", name: "Bass" },
  ],
  events: [
    {
      startSeconds: 0,
      durationSeconds: 1,
      midi: 69,
      velocity: 0.8,
      partId: "soprano",
    },
    {
      startSeconds: 3,
      durationSeconds: 2,
      midi: 45,
      velocity: 0.8,
      partId: "bass",
    },
    {
      startSeconds: 7,
      durationSeconds: 1,
      midi: 72,
      velocity: 0.8,
      partId: "soprano",
    },
  ],
};

test("loads all parts enabled and seeks to a requested position", () => {
  const progress = [];
  const player = new MuseScorePlayer({
    onProgress: (position) => progress.push(position),
  });
  player.load(score);

  assert.deepEqual([...player.enabledParts], ["soprano", "bass"]);
  player.seek(4.25);
  assert.equal(player.position, 4.25);
  assert.equal(player.nextEventIndex, 1);
  assert.equal(progress.at(-1), 4.25);
});

test("seeking during playback keeps transport active and schedules the new position", () => {
  const states = [];
  const progress = [];
  const scheduled = [];
  const player = new MuseScorePlayer({
    onStateChange: (playing) => states.push(playing),
    onProgress: (position) => progress.push(position),
  });
  player.load(score);
  player.context = { currentTime: 12 };
  player.playing = true;
  player.startedAt = 11;
  player.scheduler = 12345;
  player.stopNodes = () => {};
  player.scheduleNote = (event, position) => scheduled.push([event.partId, position]);

  player.seek(4.25);

  assert.equal(player.playing, true);
  assert.equal(player.scheduler, 12345);
  assert.equal(player.currentPosition(), 4.25);
  assert.deepEqual(states, []);
  assert.deepEqual(scheduled, [["bass", 4.25]]);
  assert.equal(progress.at(-1), 4.25);
});

test("seeking into a long note still plays it after shorter notes have ended", () => {
  const player = new MuseScorePlayer();
  player.load({
    ...score,
    duration: 10,
    events: [
      { partId: "soprano", startSeconds: 0, durationSeconds: 8 },
      { partId: "bass", startSeconds: 1, durationSeconds: 1 },
      { partId: "bass", startSeconds: 6, durationSeconds: 1 },
    ],
  });
  player.context = { currentTime: 12 };
  player.playing = true;
  player.startedAt = 11;
  player.stopNodes = () => {};
  const scheduled = [];
  player.scheduleNote = (event) => scheduled.push(event.partId);

  assert.equal(player.findEventIndex(3), 0);
  player.seek(3);

  assert.equal(player.nextEventIndex, 2);
  assert.ok(scheduled.includes("soprano"));
});

test("pause cancels a playback start still waiting for audio context", async () => {
  const player = new MuseScorePlayer();
  player.load(score);
  let resume;
  player.ensureContext = () => new Promise((resolve) => { resume = resolve; });
  player.context = { currentTime: 2 };

  const starting = player.play();
  player.pause();
  resume();
  await starting;

  assert.equal(player.playing, false);
  assert.equal(player.scheduler, null);
});

test("part controls can mute and restore an individual part", () => {
  const player = new MuseScorePlayer();
  player.load(score);

  player.setPartEnabled("bass", false);
  assert.equal(player.enabledParts.has("bass"), false);
  assert.equal(player.enabledParts.has("soprano"), true);

  player.setPartEnabled("bass", true);
  assert.equal(player.enabledParts.has("bass"), true);
});

test("changing one part during playback leaves other parts sounding", () => {
  const player = new MuseScorePlayer();
  player.load({
    ...score,
    events: [
      { partId: "soprano", startSeconds: 0, durationSeconds: 6 },
      { partId: "bass", startSeconds: 3, durationSeconds: 2 },
      { partId: "soprano", startSeconds: 7, durationSeconds: 1 },
    ],
  });
  player.context = { currentTime: 14 };
  player.playing = true;
  player.startedAt = 10;
  player.nextEventIndex = 2;
  const stopped = [];
  const scheduled = [];
  const sopranoNode = { partId: "soprano", oscillator: { stop: () => stopped.push("soprano") } };
  const bassNode = { partId: "bass", oscillator: { stop: () => stopped.push("bass") } };
  player.nodes.add(sopranoNode);
  player.nodes.add(bassNode);
  player.scheduleNote = (event) => scheduled.push(event.partId);

  player.setPartEnabled("bass", false);
  assert.deepEqual(stopped, ["bass"]);
  assert.equal(player.nodes.has(sopranoNode), true);
  assert.deepEqual(scheduled, []);

  player.setPartEnabled("bass", true);
  assert.deepEqual(stopped, ["bass"]);
  assert.deepEqual(scheduled, ["bass"]);
  assert.equal(player.playing, true);
  assert.equal(player.nextEventIndex, 2);

  player.setPartEnabled("bass", true);
  assert.deepEqual(scheduled, ["bass"]);
});

test("part volume can be boosted and is clamped to a safe range", () => {
  const player = new MuseScorePlayer();
  player.load(score);

  player.setPartVolume("soprano", 1.65);
  assert.equal(player.getPartVolume("soprano"), 1.65);

  player.setPartVolume("soprano", 100);
  assert.equal(
    player.getPartVolume("soprano"),
    decibelsToGain(MAX_PART_DECIBELS),
  );

  player.setPartVolume("soprano", -1);
  assert.equal(player.getPartVolume("soprano"), 0);
});

test("converts mixer decibels to linear audio gain", () => {
  assert.equal(decibelsToGain(0), 1);
  assert.ok(Math.abs(decibelsToGain(6) - 1.9953) < 0.0001);
  assert.ok(Math.abs(decibelsToGain(-6) - 0.5012) < 0.0001);
  assert.equal(SCORE_MASTER_GAIN, 0.32);
});

test("score playback loops by default at the end", () => {
  const progress = [];
  const player = new MuseScorePlayer({
    onProgress: (position) => progress.push(position),
  });
  player.load(score);
  player.context = { currentTime: 12 };
  player.playing = true;
  player.position = score.duration;
  progress.length = 0;
  let scheduled = 0;
  player.scheduleUpcoming = () => {
    scheduled += 1;
    player.onProgress(player.currentPosition(), score.duration);
  };

  player.finish();

  assert.equal(player.looping, true);
  assert.equal(player.playing, true);
  assert.equal(player.position, 0);
  assert.equal(player.startedAt, 12);
  assert.equal(player.nextEventIndex, 0);
  assert.equal(progress.at(-1), 0);
  assert.equal(scheduled, 1);
});

test("score playback can finish when looping is disabled", () => {
  const states = [];
  const player = new MuseScorePlayer({
    onStateChange: (playing) => states.push(playing),
  });
  player.load(score);
  player.setLooping(false);
  player.playing = true;

  player.finish();

  assert.equal(player.looping, false);
  assert.equal(player.playing, false);
  assert.equal(player.position, score.duration);
  assert.equal(states.at(-1), false);
});

test("score audio can be suspended between modes and resumed on play", async () => {
  const player = new MuseScorePlayer();
  let suspendCount = 0;
  player.context = {
    state: "running",
    async suspend() {
      suspendCount += 1;
      this.state = "suspended";
    },
  };

  await player.suspendAudio();

  assert.equal(suspendCount, 1);
  assert.equal(player.context.state, "suspended");
});

test("seek positions are clamped to the score duration", () => {
  const player = new MuseScorePlayer();
  player.load(score);
  player.seek(100);
  assert.equal(player.position, 8);
  player.seek(-5);
  assert.equal(player.position, 0);
});

test("preview selects the displayed part's sounding notes, including chords", () => {
  const chordScore = {
    ...score,
    events: [
      { partId: "soprano", startSeconds: 1, durationSeconds: 1, midi: 69 },
      { partId: "soprano", startSeconds: 1, durationSeconds: 1, midi: 72 },
      { partId: "bass", startSeconds: 1, durationSeconds: 1, midi: 45 },
    ],
  };
  assert.deepEqual(previewEventsAt(chordScore, "soprano", 1.5).map((note) => note.midi), [69, 72]);
  assert.deepEqual(previewEventsAt(chordScore, "soprano", 2), []);
  assert.deepEqual(previewEventsAt(chordScore, "soprano", 0.5), []);
});

test("preview sustains while held without moving playback, then releases", async () => {
  const player = new MuseScorePlayer();
  player.load(score);
  const oscillators = [];
  const context = {
    currentTime: 10,
    createOscillator() {
      const oscillator = {
        frequency: { setValueAtTime() {} },
        connect(gain) { return gain; },
        addEventListener() {},
        start() { this.started = true; },
        stop(at) { this.stoppedAt = at; },
      };
      oscillators.push(oscillator);
      return oscillator;
    },
    createGain() {
      return {
        gain: {
          value: 0,
          setValueAtTime(value) { this.value = value; },
          linearRampToValueAtTime(value) { this.value = value; },
          cancelScheduledValues() {},
          setTargetAtTime(value) { this.value = value; },
        },
        connect() { return this; },
        disconnect() {},
      };
    },
  };
  player.ensureContext = async () => { player.context = context; };
  player.outputForPart = () => ({});

  assert.equal(await player.previewAt(0.25, "soprano"), true);
  assert.equal(oscillators.length, 1);
  assert.equal(oscillators[0].started, true);
  assert.equal(oscillators[0].stoppedAt, undefined);
  assert.equal(player.position, 0);
  assert.equal(player.playing, false);

  player.stopPreview();
  assert.equal(oscillators[0].stoppedAt, 10.06);
  player.stopPreview(true);
  assert.equal(oscillators[0].stoppedAt, 10);
});

test("muted parts do not sound during score preview", async () => {
  const player = new MuseScorePlayer();
  player.load(score);
  player.setPartEnabled("soprano", false);
  assert.equal(await player.previewAt(0.25, "soprano"), false);
});

test("releasing before audio resumes prevents a late preview", async () => {
  const player = new MuseScorePlayer();
  player.load(score);
  let resume;
  player.ensureContext = () => new Promise((resolve) => { resume = resolve; });
  const preview = player.previewAt(0.25, "soprano");
  player.stopPreview();
  resume();
  assert.equal(await preview, false);
  assert.equal(player.previewNodes.size, 0);
});

test("returns quiet visualization bands before audio starts", () => {
  const player = new MuseScorePlayer();
  assert.deepEqual(player.visualizationLevels(5), [0, 0, 0, 0, 0]);
});

test("maps active score notes into distinct visualization bands", () => {
  const player = new MuseScorePlayer();
  player.load(score);
  player.playing = true;
  player.position = 0.2;
  const levels = player.visualizationLevels(9);
  player.playing = false;

  assert.ok(Math.max(...levels) > 0.5);
  assert.ok(new Set(levels.map((level) => level.toFixed(2))).size > 2);
});

test("crossfades consecutive pitches without smearing rests or staccato", () => {
  const note = (startSeconds, durationSeconds, midi, extra = {}) => ({
    startSeconds, durationSeconds, midi, partId: "tenor", ...extra,
  });
  const first = note(0, .25, 60, { slurToNext: true });
  const second = note(.25, .25, 62);
  const third = note(.65, .1, 64, { staccato: true });
  const fourth = note(.75, .25, 65);
  const phrases = playbackPhrasing([first, second, third, fourth]);
  assert.equal(phrases.get(first).release, .03);
  assert.equal(phrases.get(second).attack, .03);
  assert.equal(phrases.get(second).release, undefined);
  assert.equal(phrases.has(third), false);
  assert.equal(phrases.has(fourth), false);
  const last = playbackEnvelope(0, .28, phrases.get(first));
  const incoming = playbackEnvelope(.25, .5, phrases.get(second));
  assert.equal(last.releaseStart, .25);
  assert.equal(incoming.attackEnd, .28);
});

test("books the first note of a loop before the previous pass ends", () => {
  const player = new MuseScorePlayer();
  player.load(score);
  player.context = { currentTime: 27.5 };
  player.playing = true;
  player.startedAt = 20;
  player.nextEventIndex = 2;
  const scheduled = [];
  player.scheduleNote = (event, position, now, cycle) => {
    scheduled.push({ cycle, onset: now + event.startSeconds - position });
  };
  player.scheduleUpcoming();
  assert.deepEqual(scheduled, [{cycle: 0, onset: 27}, {cycle: 1, onset: 28}]);

  player.context.currentTime = 28.05;
  player.scheduleUpcoming();
  assert.equal(scheduled.length, 2);
  assert.ok(Math.abs(player.currentPosition() - .05) < .00001);
});

test("changing speed during playback keeps position and schedules slower notes at the original pitch", () => {
  const player = new MuseScorePlayer();
  player.load(score);
  const notes = [];
  const gain = {
    gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
    connect() {},
  };
  player.context = {
    currentTime: 12,
    createGain: () => gain,
    createOscillator: () => ({
      frequency: { setValueAtTime: (value, time) => notes.push([value, time]) },
      connect: () => gain,
      addEventListener() {},
      start() {},
      stop: (time) => notes.push(time),
    }),
  };
  player.outputForPart = () => ({});
  player.playing = true;
  player.resetClock(2.5);
  player.setPlaybackRate(.5);

  assert.equal(player.currentPosition(), 2.5);
  assert.equal(player.playing, true);
  assert.deepEqual(notes, [[110, 13], 17.02]);
  player.context.currentTime = 13;
  assert.equal(player.currentPosition(), 3);
  player.context.currentTime = 23.5;
  assert.equal(player.currentPosition(), .25);
});

test("switching loop off cancels next-pass notes without cutting the current pass", () => {
  const player = new MuseScorePlayer();
  player.load(score);
  player.context = { currentTime: 27.5 };
  player.playing = true;
  player.startedAt = 20;
  player.nextCycle = 1;
  player.nextEventIndex = 1;
  const stopped = [];
  player.nodes.add({ cycle: 0, oscillator: { stop: () => stopped.push(0) } });
  player.nodes.add({ cycle: 1, oscillator: { stop: () => stopped.push(1) } });
  player.setLooping(false);
  assert.deepEqual(stopped, [1]);
  assert.equal(player.nextEventIndex, score.events.length);
  assert.equal(player.currentPosition(), 7.5);
});
