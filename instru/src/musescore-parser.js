import { extractMuseScoreXml } from "./zip.js";

const DURATION_QUARTERS = {
  maxima: 32,
  longa: 16,
  breve: 8,
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  "16th": 0.25,
  "32nd": 0.125,
  "64th": 0.0625,
  "128th": 0.03125,
  "256th": 0.015625,
  "512th": 0.0078125,
  "1024th": 0.00390625,
};

const MAX_FILE_SIZE = 30 * 1024 * 1024;
const MAX_NOTES = 12000;
const MAX_DURATION_SECONDS = 60 * 60;

function directChildren(element, tagName) {
  return [...element.childNodes].filter(
    (child) => child.nodeType === 1 && child.tagName === tagName,
  );
}

function directChild(element, tagName) {
  return (
    [...element.childNodes].find(
      (child) => child.nodeType === 1 && child.tagName === tagName,
    ) ?? null
  );
}

export function measureVoiceContainers(measure) {
  const voices = directChildren(measure, "voice");
  return voices.length ? voices : [measure];
}

function childText(element, tagName) {
  if (!element) {
    return "";
  }
  return directChild(element, tagName)?.textContent?.trim() ?? "";
}

export function fractionToTicks(fraction, division) {
  const match = String(fraction).trim().match(/^(-?\d+)\s*\/\s*(\d+)$/);
  if (!match || Number(match[2]) === 0) {
    return null;
  }
  return (Number(match[1]) / Number(match[2])) * division * 4;
}

export function durationToTicks(element, division, measureTicks) {
  const explicitDuration = childText(element, "duration");
  if (explicitDuration) {
    const ticks = fractionToTicks(explicitDuration, division);
    if (ticks !== null) {
      return ticks;
    }
  }

  const durationType = childText(element, "durationType") || "quarter";
  if (durationType === "measure") {
    return measureTicks;
  }

  const quarterLength = DURATION_QUARTERS[durationType] ?? 1;
  const dots = Math.max(0, Number(childText(element, "dots")) || 0);
  let dotMultiplier = 1;
  let addition = 0.5;
  for (let index = 0; index < dots; index += 1) {
    dotMultiplier += addition;
    addition /= 2;
  }
  return division * quarterLength * dotMultiplier;
}

export function buildTempoMap(tempoEvents, division) {
  const ordered = [...tempoEvents]
    .filter((event) => Number.isFinite(event.tick) && event.bpm > 0)
    .sort((left, right) => left.tick - right.tick);
  const deduplicated = [{ tick: 0, bpm: 120 }];

  for (const event of ordered) {
    const previous = deduplicated.at(-1);
    if (event.tick === previous.tick) {
      previous.bpm = event.bpm;
    } else {
      deduplicated.push({ tick: event.tick, bpm: event.bpm });
    }
  }

  let seconds = 0;
  for (let index = 0; index < deduplicated.length; index += 1) {
    const current = deduplicated[index];
    const previous = deduplicated[index - 1];
    if (previous) {
      seconds +=
        ((current.tick - previous.tick) * 60) / (previous.bpm * division);
    }
    current.seconds = seconds;
  }

  return deduplicated;
}

export function tickToSeconds(tick, tempoMap, division) {
  let tempo = tempoMap[0];
  for (let index = 1; index < tempoMap.length; index += 1) {
    if (tempoMap[index].tick > tick) {
      break;
    }
    tempo = tempoMap[index];
  }
  return tempo.seconds + ((tick - tempo.tick) * 60) / (tempo.bpm * division);
}

export function secondsToTick(seconds, tempoMap, division) {
  let tempo = tempoMap[0];
  for (let index = 1; index < tempoMap.length; index += 1) {
    if (tempoMap[index].seconds > seconds) break;
    tempo = tempoMap[index];
  }
  return tempo.tick + ((seconds - tempo.seconds) * tempo.bpm * division) / 60;
}

export function isPercussionPartName(name, instrumentId = "") {
  return /\b(percussion|drums?|drumset|drum kit)\b|타악|드럼|퍼커션/i.test(
    `${name} ${instrumentId}`,
  );
}

export function preferredTenorPart(parts = []) {
  const normalizedParts = parts.map((part) => ({
    part,
    name: String(part?.name ?? "").trim().toLocaleLowerCase(),
  }));
  const tenorNames = ["tenor", "테너"];

  return (
    normalizedParts.find(({ name }) => tenorNames.includes(name))?.part ??
    normalizedParts.find(({ name }) =>
      tenorNames.some((tenorName) => name.includes(tenorName)),
    )?.part ??
    null
  );
}

function clefForType(type) {
  if (type.startsWith("F")) {
    return type.includes("8vb") ? "bass-8vb" : "bass";
  }
  if (type.startsWith("G")) {
    if (type.includes("8vb")) {
      return "treble-8vb";
    }
    if (type.includes("8va")) {
      return "treble-8va";
    }
    return "treble";
  }
  return null;
}

function readClef(clef) {
  return clefForType(childText(clef, "concertClefType") || childText(clef, "transposingClefType"));
}

function staffClef(staff) {
  const firstMeasure = staff && directChild(staff, "Measure");
  return readClef(firstMeasure?.getElementsByTagName("Clef")[0]);
}

function parseParts(scoreElement, staffElements) {
  const partElements = directChildren(scoreElement, "Part");
  let staffCursor = 0;

  return partElements.map((part, partIndex) => {
    const partStaffs = directChildren(part, "Staff");
    const staffIds = partStaffs
      .map((staff) => staff.getAttribute("id"))
      .filter(Boolean);

    if (!staffIds.length) {
      const count = Math.max(1, partStaffs.length);
      staffIds.push(
        ...staffElements
          .slice(staffCursor, staffCursor + count)
          .map((staff) => staff.getAttribute("id") || String(staffCursor + 1)),
      );
      staffCursor += count;
    }

    const instrument = directChild(part, "Instrument");
    const instrumentId = childText(instrument, "instrumentId");
    const rawName =
      childText(instrument, "longName") ||
      childText(part, "longName") ||
      childText(part, "trackName") ||
      childText(instrument, "trackName") ||
      instrumentId ||
      `Part ${partIndex + 1}`;
    const scoreStaffs = staffIds.map((id) =>
      staffElements.find((staff) => staff.getAttribute("id") === id),
    ).filter(Boolean);
    const staffGroups = partStaffs.map((staff) =>
      directChild(staff, "StaffType")?.getAttribute("group"),
    );
    const hasDrumInstrument = isPercussionPartName("", instrumentId) ||
      childText(instrument, "useDrumset") === "1" || staffGroups.includes("percussion");
    const hasPercussionLabel = isPercussionPartName(rawName);
    // A pitched part with lyrics may belong to the vocal percussion singer.
    const isVocalPercussion = hasPercussionLabel && staffGroups.includes("pitched") &&
      scoreStaffs.some((staff) => staff.getElementsByTagName("Lyrics").length > 0);

    return {
      id: `part-${partIndex + 1}`,
      name: rawName.replace(/^.*\./, "").replaceAll("_", " "),
      staffIds,
      clef:
        scoreStaffs.map(staffClef)
          .find(Boolean) ?? partStaffs.map((staff) => clefForType(childText(staff, "defaultClef"))).find(Boolean) ?? null,
      isPercussion: hasDrumInstrument || (hasPercussionLabel && !isVocalPercussion),
    };
  });
}

function partForStaff(parts, staffId, fallbackIndex) {
  return (
    parts.find((part) => part.staffIds.includes(staffId)) ??
    parts[Math.min(fallbackIndex, parts.length - 1)] ?? {
      id: `part-${fallbackIndex + 1}`,
      name: `Part ${fallbackIndex + 1}`,
      staffIds: [staffId],
    }
  );
}

function spannerDestination(element, type, item, measureStarts, division) {
  const spans = element.tagName === "Spanner" ? [element] : directChildren(element, "Spanner");
  for (const span of spans) {
    if (span.getAttribute("type") !== type) continue;
    const location = directChild(directChild(span, "next") ?? span, "location");
    if (!location) continue;
    const delta = Number(childText(location, "measures")) || 0;
    const fraction = fractionToTicks(childText(location, "fractions"), division) ?? 0;
    const start = measureStarts[item.measureIndex + delta];
    if (!Number.isFinite(start)) continue;
    return start + item.startTick - measureStarts[item.measureIndex] + fraction;
  }
  return null;
}

function hasTieStart(note) {
  return [...note.getElementsByTagName("Spanner")].some(
    (spanner) =>
      spanner.getAttribute("type") === "Tie" &&
      spanner.getElementsByTagName("Tie").length > 0 &&
      spanner.getElementsByTagName("prev").length === 0,
  );
}

function hasTiePrevious(note) {
  return [...note.getElementsByTagName("Spanner")].some(
    (spanner) =>
      spanner.getAttribute("type") === "Tie" &&
      spanner.getElementsByTagName("prev").length > 0,
  );
}

export function slurMarkers(chord) {
  const slurs = directChildren(chord, "Spanner").filter(
    (spanner) => spanner.getAttribute("type") === "Slur",
  );
  return {
    start: slurs.some((spanner) => Boolean(directChild(spanner, "Slur"))),
    end: slurs.some((spanner) => Boolean(directChild(spanner, "prev"))),
  };
}

function scoreTitle(scoreElement, fallbackName) {
  const titleNames = ["workTitle", "movementTitle"];
  const genericTitles = new Set([
    "이름 없는 악보",
    "Untitled score",
    "untitled score",
    "untitled",
  ]);

  const titleText = [...scoreElement.getElementsByTagName("Text")].find(
    (textElement) => childText(textElement, "style") === "title",
  );
  const visibleTitle = titleText ? childText(titleText, "text") : "";
  if (visibleTitle) {
    return visibleTitle.replace(/\s+/g, " ").trim();
  }

  for (const name of titleNames) {
    const meta = [...scoreElement.getElementsByTagName("metaTag")].find(
      (candidate) => candidate.getAttribute("name") === name,
    );
    const value = meta?.textContent?.trim();
    if (value && !genericTitles.has(value.toLowerCase())) {
      return value;
    }
  }

  return fallbackName.replace(/\.(mscz|mscx)$/i, "") || "Untitled";
}

export function parseMuseScoreXml(xml, fallbackName = "MuseScore") {
  if (typeof DOMParser === "undefined") {
    throw new Error("XML_PARSER_UNSUPPORTED");
  }

  return parseMuseScoreDocument(new DOMParser().parseFromString(xml, "application/xml"), fallbackName);
}

export function parseMuseScoreDocument(document, fallbackName = "MuseScore") {
  if (document.getElementsByTagName("parsererror").length > 0) {
    throw new Error("INVALID_MSCX");
  }

  const scoreElement = document.getElementsByTagName("Score")[0];
  if (!scoreElement) {
    throw new Error("INVALID_MSCX");
  }

  const division = Number(childText(scoreElement, "Division")) || 480;
  const staffElements = directChildren(scoreElement, "Staff");
  let parts = parseParts(scoreElement, staffElements);
  if (!parts.length) {
    parts = staffElements.map((staff, index) => ({
      id: `part-${index + 1}`,
      name: `Part ${index + 1}`,
      staffIds: [staff.getAttribute("id") || String(index + 1)],
      clef: staffClef(staff),
    }));
  }

  const events = [];
  const tempoEvents = [];
  const measureMarkers = [];
  const lyrics = [];
  const activeTies = new Map();
  const activeSlurs = new Map();
  const notation = { notes: [], rests: [], ties: [], slurs: [], tuplets: [], marks: [] };

  for (let staffIndex = 0; staffIndex < staffElements.length; staffIndex += 1) {
    const staff = staffElements[staffIndex];
    const staffId = staff.getAttribute("id") || String(staffIndex + 1);
    const part = partForStaff(parts, staffId, staffIndex);
    const partIndex = parts.indexOf(part);
    const sourceInstrument = directChildren(scoreElement, "Part")[partIndex];
    const instrument = directChild(sourceInstrument ?? scoreElement, "Instrument");
    const drumset = new Map(
      [...(instrument?.getElementsByTagName("Drum") ?? [])]
        .map((drum) => [Number(drum.getAttribute("pitch")), drum]),
    );
    let measureStart = 0;
    let timeNumerator = 4;
    let timeDenominator = 4;
    const measures = directChildren(staff, "Measure");
    const measureStarts = [];
    const explicitSpans = [];
    const hairpins = [];
    const clefChanges = [];
    const firstWrittenIndex = notation.notes.length;
    const notationTies = new Map();
    const openSlurs = new Map();

    for (
      let measureIndex = 0;
      measureIndex < measures.length;
      measureIndex += 1
    ) {
      const measure = measures[measureIndex];
      const currentMeasureStart = measureStart;
      measureStarts.push(currentMeasureStart);
      const timeSignature = measure.getElementsByTagName("TimeSig")[0];
      if (timeSignature) {
        timeNumerator = Number(childText(timeSignature, "sigN")) || timeNumerator;
        timeDenominator =
          Number(childText(timeSignature, "sigD")) || timeDenominator;
      }
      const keySignature = measure.getElementsByTagName("KeySig")[0];
      const keyCount = keySignature
        ? Number(childText(keySignature, "concertKey") || childText(keySignature, "accidental"))
        : null;

      const explicitMeasureLength = fractionToTicks(
        measure.getAttribute("len") ?? "",
        division,
      );
      const measureTicks =
        explicitMeasureLength ??
        (timeNumerator * division * 4) / timeDenominator;
      let furthestCursor = measureStart;
      // MuseScore 2 stores Chord/Rest nodes directly below Measure, while
      // newer files wrap them in one or more voice nodes.
      const voices = measureVoiceContainers(measure);
      const measureNumber =
        measure.getAttribute("no") ||
        measure.getAttribute("number") ||
        measureIndex + 1;

      for (let voiceIndex = 0; voiceIndex < voices.length; voiceIndex += 1) {
        const voice = voices[voiceIndex];
        let cursor = measureStart;
        const tuplets = [];
        const voiceKey = `${staffId}:${voiceIndex}`;

        for (const item of [...voice.childNodes].filter(
          (node) => node.nodeType === 1,
        )) {
          if (item.tagName === "tick") {
            const tick = Number(item.textContent);
            if (Number.isFinite(tick)) {
              cursor = tick;
            }
            continue;
          }

          if (item.tagName === "Tuplet") {
            const actual = Number(childText(item, "actualNotes")) || 1;
            const normal = Number(childText(item, "normalNotes")) || 1;
            tuplets.push({ partId: part.id, voiceKey, startTick: cursor, actual, normal });
            continue;
          }
          if (item.tagName === "endTuplet") {
            const tuplet = tuplets.pop();
            if (tuplet && cursor > tuplet.startTick) {
              notation.tuplets.push({ ...tuplet, endTick: cursor });
            }
            continue;
          }

          if (item.tagName === "Tempo") {
            const beatsPerSecond = Number(childText(item, "tempo"));
            if (beatsPerSecond > 0) {
              if (staffIndex === 0 && !notation.marks.some((mark) =>
                mark.type === "tempo" && mark.startTick === cursor)) {
                notation.marks.push({ type: "tempo", text: String(Math.round(beatsPerSecond * 60)), startTick: cursor });
              }
              tempoEvents.push({
                tick: cursor,
                bpm: beatsPerSecond * 60,
              });
            }
            continue;
          }

          if (item.tagName === "location") {
            const fractionTicks = fractionToTicks(
              childText(item, "fractions"),
              division,
            );
            const measureOffset = Number(childText(item, "measures")) || 0;
            cursor +=
              (fractionTicks ?? 0) + measureOffset * measureTicks;
            continue;
          }

          if (!part.isPercussion && item.tagName === "Dynamic") {
            const text = childText(item, "subtype");
            if (text) notation.marks.push({ type: "dynamic", text, partId: part.id, startTick: cursor });
            continue;
          }
          if (!part.isPercussion && item.tagName === "Clef") {
            const clef = readClef(item);
            if (clef) {
              clefChanges.push({ startTick: cursor, clef });
              if (cursor > 0 && childText(item, "isHeader") !== "1") {
                notation.marks.push({ type: "clef", partId: part.id, startTick: cursor, clef });
              }
            }
            continue;
          }
          if (!part.isPercussion && item.tagName === "Spanner" && item.getAttribute("type") === "HairPin") {
            const shape = directChild(item, "HairPin");
            if (shape) hairpins.push({ item, startTick: cursor, measureIndex, subtype: childText(shape, "subtype") });
            continue;
          }
          if (staffIndex === 0 && item.tagName === "BarLine") {
            const subtype = childText(item, "subtype");
            if (["end", "double", "end-repeat", "start-repeat", "end-start-repeat"].includes(subtype)) {
              notation.marks.push({ type: "barline", subtype, startTick: cursor });
            }
            continue;
          }

          if (item.tagName !== "Chord" && item.tagName !== "Rest") {
            continue;
          }

          const tupletFactor = tuplets.reduce((factor, tuplet) => factor * tuplet.normal / tuplet.actual, 1);
          const durationTicks = durationToTicks(item, division, measureTicks) * tupletFactor;
          const written = {
            startTick: cursor,
            durationTicks,
            durationType: childText(item, "durationType") || "quarter",
            dots: Math.max(0, Number(childText(item, "dots")) || 0),
            partId: part.id,
            voiceKey,
            measureIndex,
          };

          if (item.tagName === "Chord") {
            const slur = slurMarkers(item);
            const slurKey = voiceKey;
            const beamMode = childText(item, "BeamMode");
            const stemDirection = childText(item, "StemDirection");
            const articulations = directChildren(item, "Articulation").map((a) => childText(a, "subtype")).filter(Boolean);
            const slurToNext =
              slur.start || (activeSlurs.has(slurKey) && !slur.end);
            if (slur.start) activeSlurs.set(slurKey, true);
            for (const [lyricIndex, lyric] of directChildren(
              item,
              "Lyrics",
            ).entries()) {
              const text = childText(lyric, "text")
                .replace(/\s+/g, " ")
                .trim();
              if (!text) {
                continue;
              }
              lyrics.push({
                id: `lyric-${staffId}-${voiceIndex}-${measureIndex}-${lyrics.length}`,
                startTick: cursor,
                durationTicks,
                partId: part.id,
                measureIndex,
                measureNumber,
                verse:
                  Number(childText(lyric, "no")) ||
                  Number(lyric.getAttribute("no")) ||
                  lyricIndex,
                syllabic: childText(lyric, "syllabic") || "single",
                ...(childText(lyric, "ticks_f") ? {
                  extensionTicks: fractionToTicks(childText(lyric, "ticks_f"), division),
                } : {}),
                text,
              });
            }

            let firstWrittenNote = null;
            for (const note of directChildren(item, "Note")) {
              const pitch = childText(note, "pitch");
              const midi = pitch === "" ? NaN : Number(pitch);
              if (!Number.isFinite(midi)) {
                continue;
              }
              const tpcText = childText(note, "tpc");
              const parsedTpc = tpcText === "" ? null : Number(tpcText);
              const tpc = Number.isFinite(parsedTpc) ? parsedTpc : null;

              const tieKey = `${staffId}:${voiceIndex}:${midi}`;
              const tiedEvent = activeTies.get(tieKey);
              const tiedFromPrevious = hasTiePrevious(note);
              const tiedToNext = hasTieStart(note);
              if (childText(note, "visible") !== "0" && childText(item, "visible") !== "0") {
                const symbol = {
                  accidentalNatural: "♮", accidentalSharp: "♯", accidentalFlat: "♭",
                  accidentalDoubleSharp: "𝄪", accidentalDoubleFlat: "𝄫",
                }[childText(directChild(note, "Accidental"), "subtype")];
                const writtenNote = {
                  ...written,
                  id: notation.notes.length,
                  midi,
                  tpc,
                  ...(symbol ? { accidental: symbol } : {}),
                  ...(beamMode ? { beamMode } : {}),
                  ...(stemDirection ? { stemDirection } : {}),
                  ...(!firstWrittenNote && articulations.length ? { articulations } : {}),
                  ...(part.isPercussion ? {
                    percussionStep: drumset.has(midi) ? 8 - (Number(childText(drumset.get(midi), "line")) || 0) : 4,
                    head: childText(note, "head") || childText(drumset.get(midi), "head"),
                  } : {}),
                };
                const previous = notationTies.get(tieKey);
                if (tiedFromPrevious && previous) {
                  notation.ties.push({ from: previous.id, to: writtenNote.id, partId: part.id });
                }
                if (tiedToNext) notationTies.set(tieKey, writtenNote);
                else notationTies.delete(tieKey);
                notation.notes.push(writtenNote);
                firstWrittenNote ??= writtenNote;
              }

              if (tiedFromPrevious && tiedEvent) {
                tiedEvent.durationTicks =
                  cursor + durationTicks - tiedEvent.startTick;
                if (!tiedToNext) {
                  activeTies.delete(tieKey);
                }
              } else {
                const event = {
                  startTick: cursor,
                  durationTicks,
                  midi,
                  velocity: Math.max(
                    0.2,
                    Math.min(1, (Number(childText(note, "velocity")) || 80) / 100),
                  ),
                  partId: part.id,
                  voiceKey: slurKey,
                  tpc,
                  slurToNext,
                  ...(!tiedToNext && !tiedFromPrevious &&
                    articulations.some((type) => type.startsWith("articStaccato"))
                    ? { staccato: true }
                    : {}),
                };
                events.push(event);
                if (tiedToNext) {
                  activeTies.set(tieKey, event);
                }
              }

              if (events.length > MAX_NOTES) {
                throw new Error("TOO_MANY_NOTES");
              }
            }
            if (firstWrittenNote) {
              if (slur.end && openSlurs.has(voiceKey)) {
                const from = openSlurs.get(voiceKey);
                notation.slurs.push({ from: from.id, to: firstWrittenNote.id, partId: part.id });
                openSlurs.delete(voiceKey);
              }
              if (slur.start) {
                const forward = directChildren(item, "Spanner").some((spanner) =>
                  spanner.getAttribute("type") === "Slur" && directChild(spanner, "next"));
                if (forward) explicitSpans.push({ item, note: firstWrittenNote });
                else openSlurs.set(voiceKey, firstWrittenNote);
              }
            }
            if (slur.end && !slur.start) activeSlurs.delete(slurKey);
          } else {
            activeSlurs.delete(`${staffId}:${voiceIndex}`);
            if (childText(item, "visible") !== "0") {
              notation.rests.push(written);
            }
          }

          cursor += durationTicks;
          furthestCursor = Math.max(furthestCursor, cursor);
        }
      }

      measureStart = Math.max(measureStart + measureTicks, furthestCursor);
      if (staffIndex === 0) {
        measureMarkers.push({
          number: measureNumber,
          startTick: currentMeasureStart,
          endTick: measureStart,
          timeSignature: timeSignature
            ? `${timeNumerator}/${timeDenominator}`
            : null,
          keySignature: Number.isFinite(keyCount) ? keyCount : null,
        });
      }
    }
    if (clefChanges.length) {
      clefChanges.sort((left, right) => left.startTick - right.startTick);
      for (let index = firstWrittenIndex; index < notation.notes.length; index += 1) {
        const note = notation.notes[index];
        const clef = clefChanges.findLast((change) => change.startTick <= note.startTick)?.clef;
        if (clef && clef !== part.clef) note.clef = clef;
      }
    }
    for (const mark of hairpins) {
      const endTick = spannerDestination(mark.item, "HairPin", mark, measureStarts, division);
      if (endTick > mark.startTick) {
        notation.marks.push({
          type: "hairpin", partId: part.id, startTick: mark.startTick, endTick,
          diminuendo: mark.subtype === "1" || mark.subtype === "3",
        });
      }
    }
    if (explicitSpans.length) {
      const firstAtTick = new Map();
      for (const note of notation.notes) {
        if (!note.voiceKey.startsWith(`${staffId}:`)) continue;
        const key = `${note.voiceKey}:${Math.round(note.startTick)}`;
        if (!firstAtTick.has(key)) firstAtTick.set(key, note);
      }
      for (const { item, note } of explicitSpans) {
        const tick = spannerDestination(item, "Slur", note, measureStarts, division);
        const target = tick === null ? null : firstAtTick.get(`${note.voiceKey}:${Math.round(tick)}`);
        if (target && target.startTick > note.startTick) {
          notation.slurs.push({ from: note.id, to: target.id, partId: part.id });
        }
      }
    }
  }

  const tempoMap = buildTempoMap(tempoEvents, division);
  for (const event of events) {
    event.startSeconds = tickToSeconds(event.startTick, tempoMap, division);
    const endSeconds = tickToSeconds(
      event.startTick + event.durationTicks,
      tempoMap,
      division,
    );
    event.durationSeconds = Math.max(0.035, (endSeconds - event.startSeconds) * (event.staccato ? 0.5 : 1));
  }
  for (const note of notation.notes) {
    note.startSeconds = tickToSeconds(note.startTick, tempoMap, division);
    note.durationSeconds = tickToSeconds(note.startTick + note.durationTicks, tempoMap, division) - note.startSeconds;
  }
  const percussionPartIds = new Set(
    parts
      .filter((part) => part.isPercussion)
      .map((part) => part.id),
  );
  const playableEvents = events
    .filter((event) => !percussionPartIds.has(event.partId))
    .sort((left, right) => left.startSeconds - right.startSeconds);
  if (!playableEvents.length) {
    throw new Error("NO_PLAYABLE_NOTES");
  }
  const measures = measureMarkers.map((measure) => ({
    ...measure,
    startSeconds: tickToSeconds(measure.startTick, tempoMap, division),
    endSeconds: tickToSeconds(measure.endTick, tempoMap, division),
  }));
  for (const lyric of lyrics) {
    lyric.startSeconds = tickToSeconds(
      lyric.startTick,
      tempoMap,
      division,
    );
    lyric.endSeconds = tickToSeconds(
      lyric.startTick + lyric.durationTicks,
      tempoMap,
      division,
    );
  }
  const playableLyrics = lyrics
    .filter((lyric) => !percussionPartIds.has(lyric.partId))
    .sort((left, right) => left.startSeconds - right.startSeconds);

  const duration = Math.max(
    measures.at(-1)?.endSeconds ?? 0,
    ...playableEvents.map(
      (event) => event.startSeconds + event.durationSeconds,
    ),
  );
  if (duration > MAX_DURATION_SECONDS) {
    throw new Error("SCORE_TOO_LONG");
  }

  parts = parts.map((part) => ({
      ...part,
      ...(part.isPercussion ? { notationOnly: true, clef: "percussion" } : {}),
      noteCount: (part.isPercussion ? notation.notes : playableEvents).filter((event) => event.partId === part.id).length,
    }))
    .filter((part) => part.noteCount > 0);

  return {
    title: scoreTitle(scoreElement, fallbackName),
    sourceName: fallbackName,
    division,
    tempoMap,
    parts,
    events: playableEvents,
    measures,
    lyrics: playableLyrics,
    notation,
    duration,
  };
}

export async function readMuseScoreFile(input, fileName = "score.mscz") {
  const bytes =
    input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_FILE_SIZE) {
    throw new Error("FILE_TOO_LARGE");
  }

  let xml;
  if (/\.mscx$/i.test(fileName)) {
    xml = new TextDecoder().decode(bytes);
  } else if (/\.mscz$/i.test(fileName)) {
    xml = await extractMuseScoreXml(bytes);
  } else {
    throw new Error("UNSUPPORTED_SCORE_FORMAT");
  }

  return parseMuseScoreXml(xml, fileName);
}
