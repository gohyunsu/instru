import {
  activeLyricId,
  lyricTokenText,
} from "./score-lyrics.js";
import { secondsToTick, tickToSeconds } from "./musescore-parser.js";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const STAFF_HEIGHT = 124;
const STAFF_HEIGHT_WITH_LYRICS = 154;
const STAFF_GAP = 8;
const PIXELS_PER_SECOND = 76;
const PIXELS_PER_QUARTER = 72;
const EDGE_INSET = 48;
const MEASURE_ENTRY_OFFSET = 12;
const CLEF_CHANGE_WIDTH = 48;
const CLEF_CHANGE_INSET = 8;
const SAME_TICK_TOLERANCE = 1e-6;

const LETTER_INDEX = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

const NATURAL_PITCH_CLASS = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const NATURAL_TPC = {
  C: 14,
  D: 16,
  E: 18,
  F: 13,
  G: 15,
  A: 17,
  B: 19,
};

const TPC_LETTERS = ["C", "G", "D", "A", "E", "B", "F"];
const SHARP_SPELLINGS = [
  ["C", 0],
  ["C", 1],
  ["D", 0],
  ["D", 1],
  ["E", 0],
  ["F", 0],
  ["F", 1],
  ["G", 0],
  ["G", 1],
  ["A", 0],
  ["A", 1],
  ["B", 0],
];

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function accidentalSymbol(accidental) {
  const symbols = {
    "-2": "𝄫",
    "-1": "♭",
    0: "",
    1: "♯",
    2: "𝄪",
  };
  return symbols[accidental] ?? "";
}

export function noteSpelling(midi, tpc = null) {
  const roundedMidi = Math.round(midi);
  let letter;
  let accidental;

  if (Number.isInteger(tpc)) {
    letter = TPC_LETTERS[((tpc % 7) + 7) % 7];
    accidental = (tpc - NATURAL_TPC[letter]) / 7;
  }

  if (
    !letter ||
    !Number.isInteger(accidental) ||
    Math.abs(accidental) > 2
  ) {
    [letter, accidental] =
      SHARP_SPELLINGS[((roundedMidi % 12) + 12) % 12];
  }

  const octave =
    (roundedMidi - NATURAL_PITCH_CLASS[letter] - accidental) / 12 - 1;
  if (!Number.isInteger(octave)) {
    const [fallbackLetter, fallbackAccidental] =
      SHARP_SPELLINGS[((roundedMidi % 12) + 12) % 12];
    return {
      letter: fallbackLetter,
      accidental: fallbackAccidental,
      symbol: accidentalSymbol(fallbackAccidental),
      octave: Math.floor(roundedMidi / 12) - 1,
    };
  }

  return {
    letter,
    accidental,
    symbol: accidentalSymbol(accidental),
    octave,
  };
}

export function clefForEvents(events) {
  if (!events.length) {
    return "treble";
  }
  const ordered = events
    .map((event) => event.midi)
    .filter(Number.isFinite)
    .sort((left, right) => left - right);
  if (!ordered.length) {
    return "treble";
  }
  const median = ordered[Math.floor(ordered.length / 2)];
  return median < 58 ? "bass" : "treble";
}

export function staffStepForNote(midi, tpc, clef = "treble") {
  const spelling = noteSpelling(midi, tpc);
  let displayOctave = spelling.octave;
  if (clef.endsWith("8vb")) {
    displayOctave += 1;
  } else if (clef.endsWith("8va")) {
    displayOctave -= 1;
  }
  const diatonicIndex =
    displayOctave * 7 + LETTER_INDEX[spelling.letter];
  const bottomLineIndex =
    clef.startsWith("bass")
      ? 2 * 7 + LETTER_INDEX.G
      : 4 * 7 + LETTER_INDEX.E;
  return diatonicIndex - bottomLineIndex;
}

export function visibleEvents(events, startSeconds, endSeconds) {
  return events.filter(
    (event) =>
      event.startSeconds <= endSeconds &&
      event.startSeconds + event.durationSeconds >= startSeconds,
  );
}

export function scrollLeftForPosition(
  position,
  pixelsPerSecond = PIXELS_PER_SECOND,
) {
  return Math.max(0, Number(position) || 0) * pixelsPerSecond;
}

export function positionForScrollLeft(
  scrollLeft,
  duration,
  pixelsPerSecond = PIXELS_PER_SECOND,
) {
  return clamp(
    Math.max(0, Number(scrollLeft) || 0) / pixelsPerSecond,
    0,
    Math.max(0, Number(duration) || 0),
  );
}

export function scoreOffsetForTime(score, time) {
  if (!score?.tempoMap?.length) return scrollLeftForPosition(time);
  return scoreOffsetForTick(
    score,
    secondsToTick(time, score.tempoMap, score.division),
  );
}

export function scoreTimeForOffset(score, offset) {
  if (!score?.tempoMap?.length) {
    return positionForScrollLeft(offset, score?.duration ?? 0);
  }
  const tick = scoreTickForOffset(score, offset);
  return clamp(tickToSeconds(tick, score.tempoMap, score.division), 0, score.duration);
}

export function measureHeaderWidth(measure) {
  const keyGlyphCount = measure.keyGlyphCount ?? Math.abs(measure.keySignature ?? 0);
  return MEASURE_ENTRY_OFFSET +
    (measure.timeSignature ? 25 : 0) +
    keySignatureWidth(keyGlyphCount);
}

function keySignatureWidth(glyphCount) {
  return glyphCount ? Math.max(25, glyphCount * 9 + 5) : 0;
}

export function scoreLayoutBoundaries(measures, clefChanges = []) {
  const widths = new Map();
  for (const measure of measures) {
    if (Number.isFinite(measure.startTick)) widths.set(measure.startTick, measureHeaderWidth(measure));
  }
  for (const startTick of new Set(clefChanges.map((change) => change.startTick))) {
    if (Number.isFinite(startTick)) widths.set(startTick, (widths.get(startTick) ?? 0) + CLEF_CHANGE_WIDTH);
  }
  return [...widths].sort(([left], [right]) => left - right)
    .map(([startTick, width]) => ({ startTick, width }));
}

function positionAlongStaff(score, position, reverse = false) {
  const pixelsPerTick = (score?.pixelsPerQuarter ?? PIXELS_PER_QUARTER) / (score?.division || 480);
  const points = score?.lyricLayout ?? [];
  const source = reverse ? "offset" : "tick";
  const target = reverse ? "tick" : "offset";
  const scale = reverse ? 1 / pixelsPerTick : pixelsPerTick;
  let lower = 0;
  let upper = points.length;
  while (lower < upper) {
    const index = Math.floor((lower + upper) / 2);
    if (points[index][source] <= position) lower = index + 1;
    else upper = index;
  }
  const before = points[lower - 1];
  const after = points[lower];
  if (!before) return position * scale;
  const slope = after ? (after[target] - before[target]) / (after[source] - before[source]) : scale;
  return before[target] + (position - before[source]) * slope;
}

// Space for signatures and clef changes moves every later position together. Dense lyric intervals
// add spacing locally, with the same mapping for rendering and seeking.
export function scoreOffsetForTick(score, tick, beforeBoundary = false) {
  const target = Math.max(0, Number(tick) || 0);
  let offset = positionAlongStaff(score, target);
  const boundaries = score?.layoutBoundaries ?? scoreLayoutBoundaries(score?.measures ?? []);
  for (const { startTick, width } of boundaries) {
    const difference = startTick - target;
    if (difference > SAME_TICK_TOLERANCE || (beforeBoundary && Math.abs(difference) <= SAME_TICK_TOLERANCE)) break;
    offset += width;
  }
  return offset;
}

function scoreTickForOffset(score, offset) {
  const target = Math.max(0, Number(offset) || 0);
  let headerWidth = 0;
  const boundaries = score.layoutBoundaries ?? scoreLayoutBoundaries(score.measures ?? []);
  for (const { startTick, width } of boundaries) {
    const beforeHeader = positionAlongStaff(score, startTick) + headerWidth;
    if (target < beforeHeader) break;
    if (target <= beforeHeader + width) return startTick;
    headerWidth += width;
  }
  return positionAlongStaff(score, Math.max(0, target - headerWidth), true);
}

export function keySignatureLabel(count) {
  if (!Number.isFinite(count)) return "";
  if (count === 0) return "♮";
  return `${Math.abs(count)}${count > 0 ? "♯" : "♭"}`;
}

const KEY_LETTERS = { sharps: "FCGDAEB", flats: "BEADGCF" };
const KEY_STEPS = {
  treble: { sharps: [8, 5, 9, 6, 3, 7, 4], flats: [4, 7, 3, 6, 2, 5, 1] },
  bass: { sharps: [6, 3, 7, 4, 1, 5, 2], flats: [2, 5, 1, 4, 0, 3, -1] },
};
const FLAG_COUNTS = { eighth: 1, "16th": 2, "32nd": 3, "64th": 4, "128th": 5 };
const QUARTER_REST_PATH = `M -2 -12 Q -3 -13 -2.3 -13.4 Q -1.7 -13.8 -1 -12.9
  L 5 -5.8 L 0.2 1.6 L 5.2 8.6 Q 2.4 6.8 0.4 7.1
  C -2.6 7.5 -2.9 10.6 -0.4 13 C -4.7 11.9 -6.7 8.2 -4.4 5.6
  C -3.2 4.2 -1.2 4.5 0.2 5.2 L -4.4 0 L 0.1 -7.8 Z`;
const REST_HOOK_PATH = `M 0 0 C -1.8 2.4 -4.3 3.8 -7.4 3.3
  C -11.5 2.6 -11.2 -2.7 -7.9 -3.3 C -5.5 -3.8 -4 -1.7 -4.7 0.3
  C -2.9 0.3 -1.4 -0.8 -0.3 -2.5 Z`;

export function writtenKeySignatures(measures, clef, clefChanges = []) {
  let previous = 0;
  let clefIndex = 0;
  let activeClef = clef;
  return measures.map(({ keySignature, startTick }) => {
    while (clefChanges[clefIndex]?.startTick <= startTick) {
      activeClef = clefChanges[clefIndex].clef;
      clefIndex += 1;
    }
    if (activeClef === "percussion" || !Number.isInteger(keySignature) || keySignature === previous) return [];
    const steps = KEY_STEPS[activeClef.startsWith("bass") ? "bass" : "treble"];
    const type = keySignature < 0 ? "flats" : "sharps";
    const previousType = previous < 0 ? "flats" : "sharps";
    const retained = previousType === type ? Math.abs(keySignature) : 0;
    const cancelled = steps[previousType].slice(0, Math.abs(previous)).slice(retained);
    previous = keySignature;
    return [
      ...cancelled.map((step) => ({ step, symbol: "♮" })),
      ...steps[type].slice(0, Math.abs(keySignature)).map((step) => ({
        step, symbol: type === "flats" ? "♭" : "♯",
      })),
    ];
  });
}

function chordKey(note) {
  return `${note.voiceKey}:${note.startTick}`;
}

export function writtenBeamGroups(notes, measures, division) {
  const voices = new Map();
  const chordStarts = new Set();
  for (const note of notes) {
    const key = chordKey(note);
    if (chordStarts.has(key)) continue;
    chordStarts.add(key);
    if (!voices.has(note.voiceKey)) voices.set(note.voiceKey, []);
    voices.get(note.voiceKey).push(note);
  }
  const groups = [];
  for (const voice of voices.values()) {
    let group = [];
    const finish = () => {
      if (group.length > 1) groups.push(group);
      group = [];
    };
    let beat = division;
    let measureIndex = -1;
    for (const note of voice) {
      while (measureIndex < note.measureIndex) {
        measureIndex += 1;
        const meter = measures[measureIndex]?.timeSignature;
        if (meter) {
          const [numerator, denominator] = meter.split("/").map(Number);
          if (numerator > 0 && denominator > 0) {
            beat = division * 4 / denominator * (denominator === 8 && numerator >= 6 && numerator % 3 === 0 ? 3 : 1);
          }
        }
      }
      if (!FLAG_COUNTS[note.durationType] || note.beamMode === "no") {
        finish();
        continue;
      }
      const previous = group.at(-1);
      const measureStart = measures[note.measureIndex]?.startTick ?? 0;
      if (previous && (note.beamMode === "begin" || previous.measureIndex !== note.measureIndex ||
        previous.clef !== note.clef ||
        Math.abs(previous.startTick + previous.durationTicks - note.startTick) > 0.001 ||
        (!["mid", "end"].includes(note.beamMode) &&
          Math.floor((note.startTick - measureStart) / beat + 1e-8) !==
          Math.floor((previous.startTick - measureStart) / beat + 1e-8)))) {
        finish();
      }
      group.push(note);
      if (note.beamMode === "end") finish();
    }
    finish();
  }
  return groups;
}

export function writtenAccidentals(notes, measures, ties) {
  const symbols = new Map();
  const tied = new Set(ties.map(({ to }) => to));
  let measureIndex = -1;
  let key = 0;
  const inMeasure = new Map();
  for (const note of notes) {
    if (note.percussionStep !== undefined) continue;
    while (measureIndex < note.measureIndex) {
      measureIndex += 1;
      key = measures[measureIndex]?.keySignature ?? key;
      inMeasure.clear();
    }
    const { letter, accidental, octave, symbol } = noteSpelling(note.midi, note.tpc);
    const writtenPitch = `${note.voiceKey.split(":")[0]}:${letter}${octave}`;
    const letters = key < 0 ? KEY_LETTERS.flats : KEY_LETTERS.sharps;
    const fromKey = letters.slice(0, Math.abs(key)).includes(letter) ? Math.sign(key) : 0;
    const previous = inMeasure.get(writtenPitch) ?? fromKey;
    if (note.accidental || (!tied.has(note.id) && accidental !== previous)) {
      symbols.set(note.id, note.accidental || symbol || "♮");
    }
    if (!tied.has(note.id) || note.accidental) inMeasure.set(writtenPitch, accidental);
  }
  return symbols;
}

export function layoutForLyrics(score, lyrics) {
  const points = [];
  let padding = 0;
  const textWidth = (lyric) => Array.from(lyricTokenText(lyric)).length * 5.8;
  for (let index = 1; index < lyrics.length; index += 1) {
    const previous = lyrics[index - 1];
    const next = lyrics[index];
    const start = previous.startTick;
    const end = next.startTick;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const naturalGap = scoreOffsetForTick(score, end) - scoreOffsetForTick(score, start);
    const added = Math.ceil((textWidth(previous) + textWidth(next)) / 2 + 5 - naturalGap);
    if (added <= 0) continue;
    if (points.at(-1)?.tick !== start) {
      points.push({ tick: start, offset: positionAlongStaff(score, start) + padding });
    }
    padding += added;
    points.push({ tick: end, offset: positionAlongStaff(score, end) + padding });
  }
  return points;
}

export function lyricsForPart(score, partId) {
  const partLyrics = (score?.lyrics ?? [])
    .filter((lyric) => lyric.partId === partId)
    .sort((left, right) => left.startSeconds - right.startSeconds);
  if (!partLyrics.length) {
    return [];
  }

  const verse = Math.min(
    ...partLyrics.map((lyric) => lyric.verse ?? 0),
  );
  const seen = new Set();
  return partLyrics.filter((lyric) => {
    if ((lyric.verse ?? 0) !== verse) {
      return false;
    }
    const key = `${lyric.startTick}:${lyric.text}:${lyric.verse ?? 0}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function createSvgElement(tagName, attributes = {}, text = "") {
  const element = document.createElementNS(SVG_NAMESPACE, tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== null && value !== undefined) {
      element.setAttribute(name, String(value));
    }
  }
  if (text) {
    element.textContent = text;
  }
  return element;
}

function ledgerSteps(step) {
  const steps = [];
  if (step < 0) {
    for (let ledger = -2; ledger >= step; ledger -= 2) {
      steps.push(ledger);
    }
  } else if (step > 8) {
    for (let ledger = 10; ledger <= step; ledger += 2) {
      steps.push(ledger);
    }
  }
  return steps;
}

export class LiveScoreNotation {
  constructor(container, countElement = null, { onSeek = null } = {}) {
    this.container = container;
    this.countElement = countElement;
    this.onSeek = onSeek;
    this.score = null;
    this.timelineScore = null;
    this.partId = null;
    this.eventsByPart = new Map();
    this.clefs = new Map();
    this.eventNodes = [];
    this.activeNodes = new Set();
    this.partLyrics = [];
    this.lyricNodes = new Map();
    this.activeLyricNode = null;
    this.position = 0;
    this.viewportWidth = 0;
    this.scrollCommitTimer = null;
    this.programmaticUntil = 0;
    this.exploringUntil = 0;
    this.onHoldPrepare = null;
    this.onHoldStart = null;
    this.onHoldEnd = null;
    this.canHold = null;
    this.holdPointerId = null;
    this.holdOrigin = null;
    this.holdTimer = null;
    this.holdActive = false;

    this.svg = createSvgElement("svg", {
      class: "notation-svg",
      role: "presentation",
      "aria-hidden": "true",
    });
    this.empty = document.createElement("p");
    this.empty.className = "notation-empty";
    this.empty.textContent = "Select a part to view its notation";
    this.container.replaceChildren(this.svg, this.empty);

    this.container.addEventListener("pointerdown", (event) => this.handlePointerDown(event), {
      passive: true,
    });
    window.addEventListener("pointermove", (event) => this.handlePointerMove(event), {
      passive: true,
    });
    for (const type of ["pointerup", "pointercancel"]) {
      window.addEventListener(type, (event) => {
        if (event.pointerId === this.holdPointerId) this.cancelHold();
      });
    }
    window.addEventListener("blur", () => this.cancelHold());
    this.container.addEventListener("contextmenu", (event) => {
      if (this.holdPointerId !== null) event.preventDefault();
    });
    this.container.addEventListener("wheel", () => this.beginExploring(), {
      passive: true,
    });
    this.container.addEventListener("scroll", () => {
      this.cancelHold();
      this.handleScroll();
    }, {
      passive: true,
    });

    this.resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => this.buildTimeline(true));
    this.resizeObserver?.observe(this.container);
    this.updateLabel();
    this.updateVisibility();
  }

  setScore(score) {
    this.cancelHold();
    this.score = score;
    this.timelineScore = null;
    this.partId = null;
    this.position = 0;
    this.eventsByPart = new Map();
    this.clefs = new Map();
    this.partLyrics = [];
    this.lyricNodes.clear();
    this.activeLyricNode = null;
    this.container.classList.remove("has-lyrics");

    for (const part of score.parts) {
      const events = score.events
        .filter((event) => event.partId === part.id)
        .sort((left, right) => left.startSeconds - right.startSeconds);
      this.eventsByPart.set(part.id, events);
      this.clefs.set(part.id, part.clef || clefForEvents(events));
    }

    this.svg.replaceChildren();
    this.container.scrollLeft = 0;
    this.updateLabel();
    this.updateVisibility();
  }

  clear() {
    this.cancelHold();
    window.clearTimeout(this.scrollCommitTimer);
    this.score = null;
    this.timelineScore = null;
    this.partId = null;
    this.eventsByPart.clear();
    this.clefs.clear();
    this.eventNodes = [];
    this.activeNodes.clear();
    this.partLyrics = [];
    this.lyricNodes.clear();
    this.activeLyricNode = null;
    this.svg.replaceChildren();
    this.svg.removeAttribute("viewBox");
    this.svg.style.width = "";
    this.container.classList.remove("has-timeline", "has-lyrics");
    this.container.scrollLeft = 0;
    this.updateLabel();
    this.updateVisibility();
  }

  setPart(partId) {
    this.cancelHold();
    const exists = this.score?.parts.some((part) => part.id === partId);
    this.partId = exists ? partId : null;
    this.updateLabel();
    this.updateVisibility();
    this.buildTimeline(true);
  }

  setSeekHandler(handler) {
    this.onSeek = handler;
  }

  setHoldHandlers({ onPrepare, onStart, onEnd, canHold }) {
    this.onHoldPrepare = onPrepare;
    this.onHoldStart = onStart;
    this.onHoldEnd = onEnd;
    this.canHold = canHold;
  }

  timeForPointer(clientX) {
    const rect = this.container.getBoundingClientRect();
    const offset = this.container.scrollLeft + clientX - rect.left - this.container.clientLeft -
      this.viewportWidth / 2;
    let nearest = null;
    let distance = 12;
    for (const event of this.eventsByPart.get(this.partId) ?? []) {
      const startOffset = Number.isFinite(event.startTick)
        ? scoreOffsetForTick(this.timelineScore ?? this.score, event.startTick)
        : this.offsetForTime(event.startSeconds);
      const nextDistance = Math.abs(startOffset - offset);
      if (nextDistance < distance) {
        nearest = event;
        distance = nextDistance;
      }
    }
    return nearest?.startSeconds ?? this.timeForOffset(offset);
  }

  handlePointerDown(event) {
    this.beginExploring();
    if (this.holdPointerId !== null) {
      this.cancelHold();
      return;
    }
    if (
      !this.score || !this.partId || !this.onHoldStart ||
      !this.canHold?.() ||
      (event.pointerType === "mouse" && event.button !== 0)
    ) return;

    this.holdPointerId = event.pointerId;
    this.holdOrigin = { x: event.clientX, y: event.clientY };
    this.onHoldPrepare?.();
    this.holdTimer = window.setTimeout(() => {
      this.holdTimer = null;
      if (this.holdPointerId !== event.pointerId || !this.canHold?.()) return;
      this.holdActive = true;
      this.onHoldStart(this.timeForPointer(this.holdOrigin.x), this.partId);
    }, 480);
  }

  handlePointerMove(event) {
    if (event.pointerId !== this.holdPointerId || !this.holdOrigin) return;
    if (Math.hypot(
      event.clientX - this.holdOrigin.x,
      event.clientY - this.holdOrigin.y,
    ) > 12) this.cancelHold();
  }

  cancelHold() {
    window.clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.holdPointerId = null;
    this.holdOrigin = null;
    if (this.holdActive) this.onHoldEnd?.();
    this.holdActive = false;
  }

  refreshTheme() {
    // All notation colors come from CSS variables, so the SVG updates in place.
  }

  updateLabel() {
    if (!this.countElement) {
      return;
    }
    const part = this.score?.parts.find(
      (candidate) => candidate.id === this.partId,
    );
    this.countElement.textContent = part?.name ?? "None selected";
  }

  updateVisibility() {
    const hasTimeline = Boolean(this.score && this.partId);
    this.svg.hidden = !hasTimeline;
    this.empty.hidden = hasTimeline;
    this.container.classList.toggle("has-timeline", hasTimeline);
    if (!this.score) {
      this.empty.textContent = "No score";
    } else if (!this.partId) {
      this.empty.textContent = "Select a part to view its notation";
    }
  }

  beginExploring() {
    if (!this.partId) {
      return;
    }
    this.programmaticUntil = 0;
    this.exploringUntil = performance.now() + 1400;
  }

  handleScroll() {
    if (
      !this.score ||
      !this.partId ||
      performance.now() < this.programmaticUntil
    ) {
      return;
    }

    this.exploringUntil = performance.now() + 1400;
    const position = this.timeForOffset(this.container.scrollLeft);
    this.position = position;
    this.updateActiveNotes();
    this.updateAriaLabel();

    window.clearTimeout(this.scrollCommitTimer);
    this.scrollCommitTimer = window.setTimeout(() => {
      this.onSeek?.(position);
    }, 120);
  }

  xForTime(time) {
    return this.viewportWidth / 2 + this.offsetForTime(time);
  }

  offsetForTime(time) {
    return scoreOffsetForTime(this.timelineScore ?? this.score, time);
  }

  timeForOffset(offset) {
    return scoreTimeForOffset(this.timelineScore ?? this.score, offset);
  }

  xForTick(tick, beforeBoundary = false) {
    return this.viewportWidth / 2 +
      scoreOffsetForTick(this.timelineScore ?? this.score, tick, beforeBoundary);
  }

  xForTimedItem(item) {
    return Number.isFinite(item.startTick)
      ? this.xForTick(item.startTick)
      : this.xForTime(item.startSeconds);
  }

  noteY(event, clef, staffBottom) {
    const step = event.percussionStep ?? staffStepForNote(event.midi, event.tpc, event.clef ?? clef);
    return {
      step,
      y: staffBottom - step * (STAFF_GAP / 2),
      spelling: noteSpelling(event.midi, event.tpc),
    };
  }

  renderEvent(event, clef, group, staffBottom, accidental, beam) {
    const startX = this.xForTimedItem(event);
    const endX = Number.isFinite(event.startTick + event.durationTicks)
      ? this.xForTick(event.startTick + event.durationTicks, true)
      : this.xForTime(event.startSeconds + event.durationSeconds);
    const { step, y, spelling } = this.noteY(event, clef, staffBottom);
    const eventGroup = createSvgElement("g", {
      class: "notation-event",
    });

    if (!event.durationType && endX > startX + 7) {
      eventGroup.append(
        createSvgElement("line", {
          x1: startX + 5,
          x2: endX,
          y1: y,
          y2: y,
          class: "notation-duration",
        }),
      );
    }

    for (const ledgerStep of ledgerSteps(step)) {
      const ledgerY = staffBottom - ledgerStep * (STAFF_GAP / 2);
      eventGroup.append(
        createSvgElement("line", {
          x1: startX - 9,
          x2: startX + 9,
          y1: ledgerY,
          y2: ledgerY,
          class: "notation-ledger-line",
        }),
      );
    }

    const glyph = event.durationType ? accidental : spelling.symbol;
    if (glyph) {
      eventGroup.append(
        createSvgElement(
          "text",
          {
            x: startX - 13,
            y: y + 4,
            class: "notation-accidental",
            "text-anchor": "middle",
          },
          glyph,
        ),
      );
    }

    const quarterLength =
      event.durationTicks / (this.score.division || 480);
    const wholeNote = event.durationType
      ? ["whole", "breve", "longa", "maxima"].includes(event.durationType)
      : quarterLength >= 3.5;
    const hollowNote = event.durationType
      ? wholeNote || event.durationType === "half"
      : quarterLength >= 1.75;
    if (event.head === "cross") {
      eventGroup.append(createSvgElement("path", {
        d: `M ${startX - 4} ${y - 4} l 8 8 m 0 -8 l -8 8`, class: "notation-stem",
      }));
    } else eventGroup.append(
      createSvgElement("ellipse", {
        cx: startX,
        cy: y,
        rx: 5.6,
        ry: 4,
        transform: `rotate(-16 ${startX} ${y})`,
        class: `notation-note-head${hollowNote ? " is-hollow" : ""}`,
      }),
    );

    if (!wholeNote) {
      const stemUp = beam?.up ?? (event.stemDirection === "up" ||
        (event.stemDirection !== "down" && step < 4));
      const stemX = startX + (stemUp ? 5 : -5);
      const stemEndY = beam?.y ?? (y + (stemUp ? -24 : 24));
      eventGroup.append(
        createSvgElement("line", {
          x1: stemX,
          x2: stemX,
          y1: y,
          y2: stemEndY,
          class: "notation-stem",
        }),
      );

      const flagCount = beam ? 0 : event.durationType ? FLAG_COUNTS[event.durationType] ?? 0 :
        quarterLength < 0.375 ? 2 : quarterLength < 0.75 ? 1 : 0;
      for (let flag = 0; flag < flagCount; flag += 1) {
        const flagY = stemEndY + (stemUp ? flag * 6 : -flag * 6);
        const direction = stemUp ? 1 : -1;
        eventGroup.append(
          createSvgElement("path", {
            d: `M ${stemX} ${flagY} C ${stemX + 9} ${flagY + 3 * direction}, ${stemX + 9} ${flagY + 10 * direction}, ${stemX + 2} ${flagY + 14 * direction}`,
            class: "notation-flag",
          }),
        );
      }
    }
    this.renderDots(eventGroup, startX + 9, step % 2 === 0 ? y - STAFF_GAP / 2 : y, event.dots);
    for (const articulation of event.articulations ?? []) {
      const placement = articulation.endsWith("Below") ? 1 : -1;
      if (articulation.startsWith("articStaccato")) {
        this.renderDots(eventGroup, startX, y + placement * 9, 1);
      } else if (articulation === "wiggleSawtooth") {
        eventGroup.append(createSvgElement("text", {
          x: startX, y: y - 10, class: "notation-dynamic", "text-anchor": "middle",
        }, "∿"));
      }
    }

    group.append(eventGroup);
    this.eventNodes.push({ event, element: eventGroup });
  }

  renderBeams(group, beamGroups, clef, staffBottom) {
    const stems = new Map();
    for (const notes of beamGroups) {
      const positions = notes.map((note) => this.noteY(note, clef, staffBottom));
      const up = notes[0].stemDirection === "up" || (notes[0].stemDirection !== "down" &&
        positions.reduce((total, position) => total + position.step, 0) / notes.length < 4);
      const offset = up ? 5 : -5;
      const direction = up ? 1 : -1;
      const y = (up ? Math.min(...positions.map((p) => p.y)) - 23 : Math.max(...positions.map((p) => p.y)) + 23);
      const xs = notes.map((note) => this.xForTimedItem(note) + offset);
      const first = xs[0];
      const last = xs.at(-1);
      const slope = clamp((positions.at(-1).y - positions[0].y) * 0.35, -6, 6);
      const yAt = (x) => y + slope * (x - first) / Math.max(1, last - first);
      const line = (x1, x2, level) => group.append(createSvgElement("line", {
        x1, x2, y1: yAt(x1) + direction * level * 4,
        y2: yAt(x2) + direction * level * 4, class: "notation-beam",
      }));
      line(first, last, 0);
      for (const [index, note] of notes.entries()) {
        stems.set(chordKey(note), { up, y: yAt(xs[index]) });
        for (let level = 1; level < FLAG_COUNTS[note.durationType]; level += 1) {
          const previous = FLAG_COUNTS[notes[index - 1]?.durationType] ?? 0;
          const next = FLAG_COUNTS[notes[index + 1]?.durationType] ?? 0;
          if (next > level) line(xs[index], xs[index + 1], level);
          else if (previous <= level) {
            const delta = index === notes.length - 1 ? -7 : 7;
            line(xs[index], xs[index] + delta, level);
          }
        }
      }
    }
    return stems;
  }

  renderDots(group, x, y, count = 0) {
    for (let dot = 0; dot < Math.min(count, 4); dot += 1) {
      group.append(createSvgElement("circle", {
        cx: x + dot * 4, cy: y, r: 1.4, class: "notation-dot",
      }));
    }
  }

  renderRest(rest, group, staffBottom, sharedOnset) {
    const { durationType, dots } = rest;
    const whole = durationType === "whole" || durationType === "measure";
    const x = durationType === "measure"
      ? (this.xForTick(rest.startTick) + this.xForTick(rest.startTick + rest.durationTicks, true)) / 2
      : this.xForTimedItem(rest);
    const voiceOffset = sharedOnset ? STAFF_GAP * (rest.voiceKey.endsWith(":0") ? -1 : 1) : 0;
    const restGroup = createSvgElement("g", {
      class: "notation-rest", "data-duration": durationType,
      transform: `translate(${x} ${staffBottom - 2 * STAFF_GAP + voiceOffset})`,
    });
    const flags = FLAG_COUNTS[durationType];
    if (whole || durationType === "half") {
      restGroup.append(createSvgElement("rect", {
        x: -6.5, y: whole ? -STAFF_GAP : -4.5,
        width: 13, height: 4.5,
      }));
    } else if (flags) {
      // Each hook sits along the same diagonal stem. Shorter values add hooks above it.
      const step = STAFF_GAP * 0.85;
      const top = -5 - (flags - 1) * step;
      const tip = (y) => 4.6 - (y + 5) * 0.32;
      restGroup.append(createSvgElement("path", {
        d: `M ${tip(top)} ${top - 2} L ${tip(top) + 1.5} ${top - 2}
          L ${tip(9) + 0.3} 9 H ${tip(9) - 1.4} Z`,
      }));
      for (let flag = 0; flag < flags; flag += 1) {
        const y = -5 - flag * step;
        restGroup.append(createSvgElement("path", {
          d: REST_HOOK_PATH, transform: `translate(${tip(y)} ${y})`,
        }));
      }
    } else {
      restGroup.append(createSvgElement("path", { d: QUARTER_REST_PATH }));
    }
    this.renderDots(restGroup, 10 + ((flags ?? 1) - 1) * 1.5, -STAFF_GAP / 2, dots);
    group.append(restGroup);
  }

  renderConnection(group, from, to, clef, staffBottom, tie) {
    const x1 = this.xForTimedItem(from) + (tie ? 4 : 1);
    const x2 = this.xForTimedItem(to) - (tie ? 4 : 1);
    if (x2 <= x1 + 1) return;
    const first = this.noteY(from, clef, staffBottom);
    const last = this.noteY(to, clef, staffBottom);
    const direction = (first.step + last.step) / 2 < 4 ? 1 : -1;
    const y1 = first.y + direction * (tie ? 6 : 10);
    const y2 = last.y + direction * (tie ? 6 : 10);
    const arc = direction * Math.min(tie ? 13 : 23, 5 + (x2 - x1) / 18);
    group.append(createSvgElement("path", {
      d: `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${(y1 + y2) / 2 + arc} ${x2} ${y2}`,
      class: tie ? "notation-tie" : "notation-slur",
    }));
  }

  renderClef(group, clef, x, staffTop, staffBottom) {
    const bass = clef.startsWith("bass");
    group.append(createSvgElement("text", {
      x,
      y: staffTop + (bass ? 25 : 31),
      class: `notation-clef${bass ? " notation-clef-bass" : ""}`,
    }, clef === "percussion" ? "‖" : bass ? "𝄢" : "𝄞"));
    if (/8v[ab]$/.test(clef)) {
      group.append(createSvgElement("text", {
        x: x + 11,
        y: clef.endsWith("8vb") ? staffBottom + 19 : staffTop - 8,
        class: "notation-clef-octave",
        "text-anchor": "middle",
      }, "8"));
    }
  }

  buildTimeline(preservePosition = false) {
    if (!this.score || !this.partId) {
      this.partLyrics = [];
      this.lyricNodes.clear();
      this.activeLyricNode = null;
      this.container.classList.remove("has-lyrics");
      this.svg.replaceChildren();
      return;
    }

    this.viewportWidth = this.container.clientWidth || 360;
    const clef = this.clefs.get(this.partId) ?? "treble";
    const measures = this.score.measures ?? [];
    const written = this.score.notation;
    const clefChanges = (written?.marks ?? [])
      .filter((mark) => mark.type === "clef" && mark.partId === this.partId)
      .sort((left, right) => left.startTick - right.startTick);
    const clefChangeTicks = new Set(clefChanges.map(({ startTick }) => startTick));
    const keySignatures = writtenKeySignatures(measures, clef, clefChanges);
    const layoutMeasures = measures.map((measure, index) => ({
      ...measure, keyGlyphCount: keySignatures[index].length,
    }));
    const layoutScore = {
      ...this.score,
      layoutBoundaries: scoreLayoutBoundaries(layoutMeasures, clefChanges),
    };
    this.partLyrics = lyricsForPart(this.score, this.partId);
    this.timelineScore = { ...layoutScore, lyricLayout: layoutForLyrics(layoutScore, this.partLyrics) };
    const totalWidth =
      this.viewportWidth +
      this.offsetForTime(this.score.duration);
    const staffTop = 46;
    const staffBottom = staffTop + STAFF_GAP * 4;
    const startX = this.viewportWidth / 2 - EDGE_INSET;
    const endX =
      this.viewportWidth / 2 +
      this.offsetForTime(this.score.duration) +
      EDGE_INSET;
    const part = this.score.parts.find(
      (candidate) => candidate.id === this.partId,
    );
    const timelineHeight = this.partLyrics.length
      ? STAFF_HEIGHT_WITH_LYRICS
      : STAFF_HEIGHT;
    this.container.classList.toggle(
      "has-lyrics",
      Boolean(this.partLyrics.length),
    );
    const group = createSvgElement("g", {
      class: "notation-staff",
      "data-part-id": this.partId,
    });

    for (let line = 0; line < 5; line += 1) {
      const y = staffTop + line * STAFF_GAP;
      group.append(
        createSvgElement("line", {
          x1: startX,
          x2: endX,
          y1: y,
          y2: y,
          class: "notation-staff-line",
        }),
      );
    }

    this.renderClef(group, clef, this.viewportWidth / 2 - 39, staffTop, staffBottom);

    for (const [index, measure] of measures.entries()) {
      const x = Number.isFinite(measure.startTick)
        ? this.xForTick(measure.startTick, true)
        : this.xForTime(measure.startSeconds);
      group.append(
        createSvgElement("line", {
          x1: x,
          x2: x,
          y1: staffTop,
          y2: staffBottom,
          class: "notation-measure-line",
        }),
        createSvgElement(
          "text",
          {
            x: x + 3,
            y: staffTop - 8,
            class: "notation-measure-number",
          },
          measure.number,
        ),
      );
      const signaturesX = x + MEASURE_ENTRY_OFFSET + (clefChangeTicks.has(measure.startTick) ? CLEF_CHANGE_WIDTH : 0);
      let headerX = signaturesX;
      if (keySignatures[index].length) {
        for (const { step, symbol } of keySignatures[index]) {
          group.append(createSvgElement("text", {
            x: headerX, y: staffBottom - step * STAFF_GAP / 2 + 4,
            class: "notation-accidental notation-key-signature", "text-anchor": "middle",
          }, symbol));
          headerX += 9;
        }
        headerX = signaturesX + keySignatureWidth(keySignatures[index].length);
      }
      if (measure.timeSignature) {
        for (const [index, number] of measure.timeSignature.split("/").entries()) {
          group.append(createSvgElement("text", {
            x: headerX, y: staffTop + 15 + index * 16, class: "notation-meter",
            "text-anchor": "middle",
          }, number));
        }
      }
    }

    this.eventNodes = [];
    this.activeNodes.clear();
    const partEvents = written
      ? written.notes.filter((note) => note.partId === this.partId)
        .sort((left, right) => left.startTick - right.startTick)
      : this.eventsByPart.get(this.partId) ?? [];
    const accidentals = written ? writtenAccidentals(partEvents, this.score.measures, written.ties) : new Map();
    const beams = written
      ? this.renderBeams(group, writtenBeamGroups(partEvents, this.score.measures, this.score.division), clef, staffBottom)
      : new Map();
    const notesAtTick = new Map();
    for (const note of partEvents) {
      if (!notesAtTick.has(note.startTick)) notesAtTick.set(note.startTick, []);
      notesAtTick.get(note.startTick).push(note);
    }
    for (const rest of written?.rests ?? []) {
      if (rest.partId !== this.partId) continue;
      const sharedOnset = rest.voiceKey && notesAtTick.get(rest.startTick)?.some(
        (note) => note.voiceKey !== rest.voiceKey,
      );
      this.renderRest(rest, group, staffBottom, sharedOnset);
    }
    for (const event of partEvents) {
      this.renderEvent(event, clef, group, staffBottom, accidentals.get(event.id),
        written ? beams.get(chordKey(event)) : undefined);
    }
    if (written) {
      const notesById = new Map(partEvents.map((event) => [event.id, event]));
      for (const [connections, tie] of [[written.ties, true], [written.slurs, false]]) {
        for (const { from, to, partId } of connections) {
          if (partId !== this.partId) continue;
          const first = notesById.get(from);
          const last = notesById.get(to);
          if (first && last) this.renderConnection(group, first, last, clef, staffBottom, tie);
        }
      }
      for (const tuplet of written.tuplets) {
        if (tuplet.partId !== this.partId) continue;
        const x1 = this.xForTick(tuplet.startTick);
        const x2 = this.xForTick(tuplet.endTick, true) - 2;
        const mid = (x1 + x2) / 2;
        const y = staffBottom + 13;
        if (x2 > x1 + 14) {
          group.append(createSvgElement("path", {
            d: `M ${x1} ${y - 4} V ${y} H ${mid - 6} M ${mid + 6} ${y} H ${x2} V ${y - 4}`,
            class: "notation-tuplet-line",
          }));
        }
        group.append(createSvgElement("text", {
          x: mid, y: y + 3, class: "notation-tuplet", "text-anchor": "middle",
        }, String(tuplet.actual)));
      }
      for (const mark of written.marks) {
        if (mark.partId && mark.partId !== this.partId) continue;
        const x = this.xForTick(mark.startTick, mark.type === "barline" || mark.type === "clef");
        if (mark.type === "barline") {
          for (const [offset, width] of [[-3, 1], [0, mark.subtype === "end" ? 3 : 1]]) {
            group.append(createSvgElement("line", {
              x1: x + offset, x2: x + offset, y1: staffTop, y2: staffBottom,
              class: "notation-special-barline", "stroke-width": width,
            }));
          }
        } else if (mark.type === "clef") {
          const change = createSvgElement("g", {
            class: "notation-clef-change", "data-start-tick": mark.startTick,
          });
          this.renderClef(change, mark.clef, x + CLEF_CHANGE_INSET, staffTop, staffBottom);
          group.append(change);
        } else if (mark.type === "hairpin") {
          const end = this.xForTick(mark.endTick, true);
          const y = staffBottom + 31;
          if (end > x + 4) {
            group.append(createSvgElement("path", {
              d: mark.diminuendo ? `M ${x} ${y - 5} L ${end} ${y} L ${x} ${y + 5}` :
                `M ${end} ${y - 5} L ${x} ${y} L ${end} ${y + 5}`,
              class: "notation-tuplet-line",
            }));
          }
        } else {
          const isTempo = mark.type === "tempo";
          group.append(createSvgElement("text", {
            x: x + 3, y: isTempo ? staffTop - 28 : staffBottom + 31,
            class: isTempo ? "notation-tempo" : "notation-dynamic",
          }, isTempo ? `♩ = ${mark.text}` : mark.text));
        }
      }
    } else for (const [index, event] of partEvents.entries()) {
      if (!event.slurToNext || !event.voiceKey) continue;
      const next = partEvents.slice(index + 1).find(
        (candidate) =>
          candidate.voiceKey === event.voiceKey &&
          candidate.startTick > event.startTick,
      );
      if (!next) continue;
      const x1 = this.xForTimedItem(event);
      const x2 = this.xForTimedItem(next);
      if (x2 <= x1 + 8) continue;
      const y1 = this.noteY(event, clef, staffBottom).y + 12;
      const y2 = this.noteY(next, clef, staffBottom).y + 12;
      group.append(createSvgElement("path", {
        d: `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${Math.max(y1, y2) + 13} ${x2} ${y2}`,
        class: "notation-slur",
      }));
    }

    this.lyricNodes.clear();
    this.activeLyricNode = null;
    for (const lyric of this.partLyrics) {
      if (lyric.extensionTicks > 0) {
        const start = this.xForTimedItem(lyric) + Math.max(8, lyric.text.length * 3 + 2);
        const end = this.xForTick(lyric.startTick + lyric.extensionTicks, true);
        if (end > start) group.append(createSvgElement("line", {
          x1: start, x2: end, y1: 139, y2: 139, class: "notation-tuplet-line",
        }));
      }
      const lyricElement = createSvgElement(
        "text",
        {
          x: this.xForTimedItem(lyric),
          y: 139,
          class: "notation-lyric",
          "data-lyric-id": lyric.id,
          "text-anchor": "middle",
        },
        lyricTokenText(lyric),
      );
      group.append(lyricElement);
      this.lyricNodes.set(lyric.id, lyricElement);
    }

    this.svg.setAttribute("viewBox", `0 0 ${totalWidth} ${timelineHeight}`);
    this.svg.setAttribute("width", totalWidth);
    this.svg.setAttribute("height", timelineHeight);
    this.svg.style.width = `${totalWidth}px`;
    this.svg.style.height = `${timelineHeight}px`;
    this.svg.replaceChildren(group);
    this.updateActiveNotes();
    this.updateAriaLabel(part);

    if (preservePosition) {
      this.scrollToPosition(this.position);
    }
  }

  updateActiveNotes() {
    const nextActive = new Set();
    for (const item of this.eventNodes) {
      if (item.event.startSeconds > this.position + 0.02) {
        break;
      }
      if (
        item.event.startSeconds + item.event.durationSeconds >
        this.position
      ) {
        nextActive.add(item.element);
      }
    }

    for (const element of this.activeNodes) {
      if (!nextActive.has(element)) {
        element.classList.remove("is-active");
      }
    }
    for (const element of nextActive) {
      if (!this.activeNodes.has(element)) {
        element.classList.add("is-active");
      }
    }
    this.activeNodes = nextActive;

    const activeId = activeLyricId(this.partLyrics, this.position);
    const activeLyricNode = this.lyricNodes.get(activeId) ?? null;
    if (activeLyricNode !== this.activeLyricNode) {
      this.activeLyricNode?.classList.remove("is-active");
      activeLyricNode?.classList.add("is-active");
      this.activeLyricNode = activeLyricNode;
    }
  }

  updateAriaLabel(part = null) {
    const selectedPart =
      part ??
      this.score?.parts.find((candidate) => candidate.id === this.partId);
    if (!selectedPart) {
      return;
    }
    this.container.setAttribute(
      "aria-label",
      `${selectedPart.name} score at ${Math.floor(this.position / 60)} minutes ${Math.floor(this.position % 60)} seconds`,
    );
  }

  scrollToPosition(position) {
    const target = this.offsetForTime(position);
    if (Math.abs(this.container.scrollLeft - target) < 0.5) {
      return;
    }
    this.programmaticUntil = performance.now() + 140;
    this.container.scrollLeft = target;
  }

  render(position = this.position, force = false) {
    if (!this.score || !this.partId) {
      return;
    }

    this.position = clamp(
      Number(position) || 0,
      0,
      this.score.duration,
    );
    if (force && !this.eventNodes.length) {
      this.buildTimeline(true);
      return;
    }

    this.updateActiveNotes();
    this.updateAriaLabel();
    if (force || performance.now() >= this.exploringUntil) {
      this.scrollToPosition(this.position);
    }
  }
}
