import { midiToFrequency } from "./music.js";

const SCHEDULE_INTERVAL_MS = 50;
const LOOK_AHEAD_SECONDS = 1.2;
const AUDIO_LEAD = 0.006;
export const SCORE_MASTER_GAIN = 0.32;
export const MAX_PART_DECIBELS = 10;

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

export function decibelsToGain(decibels) {
  const value = Number(decibels);
  return Number.isFinite(value) ? 10 ** (value / 20) : 1;
}

export function previewEventsAt(score, partId, position) {
  if (!score?.parts.some((part) => part.id === partId)) return [];
  const time = clamp(Number(position) || 0, 0, score.duration);
  return score.events.filter((event) =>
    event.partId === partId &&
    event.startSeconds <= time + 0.005 &&
    event.startSeconds + event.durationSeconds > time + 0.005,
  );
}

export function playbackPhrasing(events) {
  const voices = new Map();
  const phrases = new Map();
  for (const event of events) {
    const key = event.voiceKey ?? event.partId;
    if (!voices.has(key)) voices.set(key, []);
    const groups = voices.get(key);
    if (groups.at(-1)?.[0].startSeconds === event.startSeconds) groups.at(-1).push(event);
    else groups.push([event]);
  }
  for (const groups of voices.values()) {
    for (let index = 0; index + 1 < groups.length; index += 1) {
      const following = groups[index + 1];
      for (const event of groups[index]) {
        const gap = following[0].startSeconds - event.startSeconds - event.durationSeconds;
        if (event.staccato || Math.abs(gap) > 0.002 || following.some((next) => next.midi === event.midi)) continue;
        const next = following.find((note) => !note.staccato);
        if (!next) continue;
        const blend = Math.min(event.slurToNext ? 0.03 : 0.017, event.durationSeconds / 4, next.durationSeconds / 4);
        phrases.set(event, { ...phrases.get(event), release: blend });
        const previous = phrases.get(next);
        phrases.set(next, { ...previous, attack: Math.max(previous?.attack ?? 0, blend) });
      }
    }
  }
  return phrases;
}

export function playbackEnvelope(start, end, phrase, resumed = false) {
  const duration = end - start;
  const tail = Math.min(duration * 0.24, phrase?.release ?? 0.034);
  const attack = Math.min(duration * 0.32, resumed ? 0.018 : phrase?.attack ?? 0.012);
  return { attackEnd: start + attack, releaseStart: end - tail, tail };
}

const MAX_PART_GAIN = decibelsToGain(MAX_PART_DECIBELS);

export class MuseScorePlayer {
  constructor({ onStateChange = () => {}, onProgress = () => {} } = {}) {
    this.onStateChange = onStateChange;
    this.onProgress = onProgress;
    this.context = null;
    this.master = null;
    this.compressor = null;
    this.analyser = null;
    this.frequencyData = null;
    this.voiceWave = null;
    this.score = null;
    this.enabledParts = new Set();
    this.partVolumes = new Map();
    this.partGains = new Map();
    this.looping = true;
    this.playing = false;
    this.playbackRate = 1;
    this.position = 0;
    this.startedAt = 0;
    this.nextEventIndex = 0;
    this.nextCycle = 0;
    this.stopAfterCycle = Infinity;
    this.phrasing = new Map();
    this.scheduler = null;
    this.nodes = new Set();
    this.previewNodes = new Set();
    this.previewGeneration = 0;
    this.playGeneration = 0;
  }

  load(score) {
    this.stop();
    for (const gain of this.partGains.values()) {
      gain.disconnect();
    }
    this.partGains.clear();
    this.score = score;
    this.phrasing = playbackPhrasing(score.events);
    this.enabledParts = new Set(score.parts.map((part) => part.id));
    this.partVolumes = new Map(
      score.parts.map((part) => [part.id, 1]),
    );
    this.position = 0;
    this.onProgress(0, score.duration);
  }

  async ensureContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      throw new Error("UNSUPPORTED");
    }

    if (!this.context || this.context.state === "closed") {
      this.context = new AudioContextClass({ latencyHint: "interactive" });
      this.partGains.clear();
      this.master = this.context.createGain();
      this.compressor = this.context.createDynamicsCompressor();
      this.analyser = this.context.createAnalyser();
      this.master.gain.value = SCORE_MASTER_GAIN;
      this.compressor.threshold.value = -8;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 2.5;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.12;
      this.analyser.fftSize = 256;
      this.analyser.minDecibels = -86;
      this.analyser.maxDecibels = -20;
      this.analyser.smoothingTimeConstant = 0.74;
      this.frequencyData = new Uint8Array(
        this.analyser.frequencyBinCount,
      );
      this.voiceWave = this.context.createPeriodicWave
        ? this.context.createPeriodicWave(
            new Float32Array(6),
            new Float32Array([0, 1, 0.36, 0.18, 0.08, 0.035]),
          )
        : null;
      this.master
        .connect(this.compressor)
        .connect(this.analyser)
        .connect(this.context.destination);
    }
    await this.context.resume();
  }

  outputForPart(partId) {
    let output = this.partGains.get(partId);
    if (!output) {
      output = this.context.createGain();
      output.gain.value = this.getPartVolume(partId);
      output.connect(this.master);
      this.partGains.set(partId, output);
    }
    return output;
  }

  currentPosition() {
    if (!this.playing || !this.context) {
      return this.position;
    }
    const duration = this.score?.duration ?? 0;
    if (!duration) return 0;
    const elapsed = this.scoreElapsedAt(this.context.currentTime);
    const cycle = Math.min(Math.floor(elapsed / duration), this.stopAfterCycle);
    return clamp(elapsed - cycle * duration, 0, duration);
  }

  resetClock(position) {
    this.startedAt = this.context.currentTime - position / this.playbackRate;
    this.nextEventIndex = this.findEventIndex(position);
    this.nextCycle = 0;
    this.stopAfterCycle = this.looping ? Infinity : 0;
  }

  scoreElapsedAt(contextTime) {
    return Math.max(0, contextTime - this.startedAt) * this.playbackRate;
  }

  setPlaybackRate(rate) {
    if (!Number.isFinite(rate) || rate < 0.5 || rate > 1 || rate === this.playbackRate) return;
    const position = this.currentPosition();
    this.playbackRate = rate;
    if (this.playing) this.seek(position);
  }

  findEventIndex(position) {
    if (!this.score) {
      return 0;
    }
    const events = this.score.events;
    let low = 0;
    let high = events.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (events[middle].startSeconds < position - 0.01) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    // A long note can outlast shorter notes that began after it. Check every
    // earlier event so seeking into its sustain does not silently skip it.
    for (let index = low - 1; index >= 0; index -= 1) {
      if (events[index].startSeconds + events[index].durationSeconds > position) {
        low = index;
      }
    }
    return low;
  }

  scheduleNote(event, position, contextNow, cycle = this.nextCycle) {
    if (!this.enabledParts.has(event.partId)) {
      return;
    }

    const eventEnd = event.startSeconds + event.durationSeconds;
    if (eventEnd <= position) {
      return;
    }

    const phrase = this.phrasing.get(event);
    const onset = contextNow + (event.startSeconds - position) / this.playbackRate;
    const startAt = Math.max(contextNow + AUDIO_LEAD, onset);
    const endAt = contextNow + (eventEnd - position) / this.playbackRate + (phrase?.release ?? 0);
    if (endAt - startAt < 0.005) return;
    const { attackEnd, releaseStart } = playbackEnvelope(startAt, endAt, phrase, onset < contextNow - 0.015);
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const node = { oscillator, gain, partId: event.partId, startAt, endAt, cycle };

    // A small harmonic spectrum reads more like a sung vowel than a bare sine.
    // Fall back to triangle on browsers without PeriodicWave support.
    if (this.voiceWave && oscillator.setPeriodicWave) {
      oscillator.setPeriodicWave(this.voiceWave);
    } else {
      oscillator.type = "triangle";
    }
    oscillator.frequency.setValueAtTime(midiToFrequency(event.midi), startAt);

    const peak = 0.52 * event.velocity;
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(Math.max(0.02, peak), attackEnd);
    gain.gain.linearRampToValueAtTime(
      Math.max(0.015, peak * 0.92),
      releaseStart,
    );
    gain.gain.linearRampToValueAtTime(0.0001, endAt);

    oscillator.connect(gain).connect(this.outputForPart(event.partId));
    oscillator.addEventListener(
      "ended",
      () => {
        gain.disconnect();
        this.nodes.delete(node);
      },
      { once: true },
    );
    this.nodes.add(node);
    oscillator.start(startAt);
    oscillator.stop(endAt + 0.02);
  }

  scheduleUpcoming() {
    if (!this.playing || !this.score) {
      return;
    }

    const contextNow = this.context.currentTime;
    const { duration, events } = this.score;
    const elapsed = this.scoreElapsedAt(contextNow);
    if (!duration || !events.length || elapsed >= (this.stopAfterCycle + 1) * duration) {
      this.finish();
      return;
    }
    const playingCycle = Math.floor(elapsed / duration);
    const position = elapsed - playingCycle * duration;
    if (this.nextCycle < playingCycle) {
      this.nextCycle = playingCycle;
      this.nextEventIndex = this.findEventIndex(position);
    }
    const horizon = elapsed + LOOK_AHEAD_SECONDS * this.playbackRate;
    while (this.nextCycle <= this.stopAfterCycle) {
      if (this.nextEventIndex >= events.length) {
        if (this.nextCycle === this.stopAfterCycle || (this.nextCycle + 1) * duration > horizon) break;
        this.nextCycle += 1;
        this.nextEventIndex = 0;
      }
      const event = events[this.nextEventIndex];
      const cycleStart = this.nextCycle * duration;
      if (cycleStart + event.startSeconds > horizon) break;
      this.scheduleNote(event, elapsed - cycleStart, contextNow, this.nextCycle);
      this.nextEventIndex += 1;
    }
    this.onProgress(position, this.score.duration);
  }

  async preparePreview() {
    if (this.score && !this.playing) await this.ensureContext();
  }

  async previewAt(position, partId) {
    this.stopPreview();
    if (!this.score || this.playing || !this.enabledParts.has(partId)) return false;
    const score = this.score;
    const events = previewEventsAt(score, partId, position);
    if (!events.length) return false;
    const generation = this.previewGeneration;

    await this.ensureContext();
    if (generation !== this.previewGeneration || this.playing || this.score !== score) {
      return false;
    }

    const now = this.context.currentTime;
    const peakScale = 0.52 / Math.sqrt(events.length);
    for (const event of events) {
      const oscillator = this.context.createOscillator();
      const gain = this.context.createGain();
      const node = { oscillator, gain, partId };
      if (this.voiceWave && oscillator.setPeriodicWave) {
        oscillator.setPeriodicWave(this.voiceWave);
      } else {
        oscillator.type = "triangle";
      }
      oscillator.frequency.setValueAtTime(midiToFrequency(event.midi), now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(
        Math.max(0.02, peakScale * event.velocity),
        now + 0.018,
      );
      oscillator.connect(gain).connect(this.outputForPart(partId));
      oscillator.addEventListener("ended", () => {
        gain.disconnect();
        this.previewNodes.delete(node);
      }, { once: true });
      this.previewNodes.add(node);
      oscillator.start(now);
    }
    return true;
  }

  stopPreview(immediate = false) {
    this.previewGeneration += 1;
    const now = this.context?.currentTime ?? 0;
    for (const node of this.previewNodes) {
      node.gain.gain.cancelScheduledValues(now);
      if (immediate) {
        node.gain.gain.setValueAtTime(0.0001, now);
      } else {
        node.gain.gain.setValueAtTime(node.gain.gain.value, now);
        node.gain.gain.setTargetAtTime(0.0001, now, 0.012);
      }
      try {
        node.oscillator.stop(immediate ? now : now + 0.06);
      } catch {
        // Already stopped.
      }
    }
  }

  async play() {
    if (!this.score || this.playing) {
      return;
    }
    const score = this.score;
    const generation = this.playGeneration;
    await this.ensureContext();
    if (this.score !== score || this.playGeneration !== generation || this.playing) {
      return;
    }
    this.stopPreview(true);

    if (this.position >= this.score.duration - 0.03) {
      this.position = 0;
    }
    this.playing = true;
    this.resetClock(this.position);
    this.scheduleUpcoming();
    this.scheduler = window.setInterval(
      () => this.scheduleUpcoming(),
      SCHEDULE_INTERVAL_MS,
    );
    this.onStateChange(true);
  }

  pause() {
    this.playGeneration += 1;
    if (!this.playing) {
      return;
    }
    this.position = this.currentPosition();
    this.playing = false;
    window.clearInterval(this.scheduler);
    this.scheduler = null;
    this.stopNodes();
    this.onProgress(this.position, this.score?.duration ?? 0);
    this.onStateChange(false);
  }

  async suspendAudio() {
    this.stopPreview(true);
    if (this.context?.state === "running") {
      await this.context.suspend();
    }
  }

  finish() {
    if (this.looping && this.score?.duration > 0 && this.score.events.length && this.context) {
      this.stopNodes();
      this.position = 0;
      this.resetClock(0);
      this.scheduleUpcoming();
      return;
    }

    this.playing = false;
    this.position = this.score?.duration ?? 0;
    window.clearInterval(this.scheduler);
    this.scheduler = null;
    this.stopNodes();
    this.onProgress(this.position, this.score?.duration ?? 0);
    this.onStateChange(false);
  }

  stop() {
    this.playGeneration += 1;
    this.stopPreview(true);
    const wasPlaying = this.playing;
    this.playing = false;
    this.position = 0;
    window.clearInterval(this.scheduler);
    this.scheduler = null;
    this.stopNodes();
    if (wasPlaying) {
      this.onStateChange(false);
    }
    if (this.score) {
      this.onProgress(0, this.score.duration);
    }
  }

  seek(position) {
    if (!this.score) {
      return;
    }
    this.stopPreview(true);
    this.position = clamp(position, 0, this.score.duration);
    this.nextEventIndex = this.findEventIndex(this.position);
    if (this.playing) {
      this.stopNodes();
      this.resetClock(this.position);
      this.scheduleUpcoming();
    } else {
      this.onProgress(this.position, this.score.duration);
    }
  }

  setPartEnabled(partId, enabled) {
    if (this.enabledParts.has(partId) === enabled) {
      return;
    }

    if (enabled) {
      this.enabledParts.add(partId);
    } else {
      this.enabledParts.delete(partId);
      this.stopNodes(partId);
      if ([...this.previewNodes].some((node) => node.partId === partId)) {
        this.stopPreview(true);
      }
    }

    if (this.playing && enabled) {
      const contextNow = this.context.currentTime;
      const duration = this.score.duration;
      const elapsed = this.scoreElapsedAt(contextNow);
      const activeCycle = Math.floor(elapsed / duration);
      // The scheduler may have passed notes in its lookahead window while
      // this part was muted. Restore only those notes; leave other parts alone.
      for (let cycle = activeCycle; cycle <= this.nextCycle; cycle += 1) {
        const end = cycle === this.nextCycle ? this.nextEventIndex : this.score.events.length;
        for (let index = this.findEventIndex(elapsed - cycle * duration); index < end; index += 1) {
          const event = this.score.events[index];
          if (event.partId === partId) this.scheduleNote(event, elapsed - cycle * duration, contextNow, cycle);
        }
      }
      this.scheduleUpcoming();
    }
  }

  setLooping(looping) {
    this.looping = Boolean(looping);
    this.stopAfterCycle = this.looping ? Infinity : 0;
    if (!this.playing || !this.score?.duration || !this.context) return;
    if (!this.looping) {
      const cycle = Math.floor(this.scoreElapsedAt(this.context.currentTime) / this.score.duration);
      this.stopAfterCycle = cycle;
      for (const node of this.nodes) {
        if (node.cycle > cycle) this.stopNode(node);
      }
      if (this.nextCycle > cycle) {
        this.nextCycle = cycle;
        this.nextEventIndex = this.score.events.length;
      }
    }
    this.scheduleUpcoming();
  }

  getPartVolume(partId) {
    return this.partVolumes.get(partId) ?? 1;
  }

  setPartVolume(partId, volume) {
    if (!this.score?.parts.some((part) => part.id === partId)) {
      return;
    }
    const nextVolume = clamp(Number(volume) || 0, 0, MAX_PART_GAIN);
    this.partVolumes.set(partId, nextVolume);

    const output = this.partGains.get(partId);
    if (output && this.context) {
      const now = this.context.currentTime;
      output.gain.cancelScheduledValues(now);
      output.gain.setTargetAtTime(nextVolume, now, 0.018);
    }
  }

  visualizationLevels(count = 21) {
    const bandCount = Math.max(1, Math.round(count));
    const levels = Array.from({ length: bandCount }, () => 0);
    const sampleRate = this.context?.sampleRate ?? 48000;
    const nyquist = sampleRate / 2;
    const minimumFrequency = 70;
    const maximumFrequency = Math.min(3200, nyquist);

    if (this.analyser && this.frequencyData) {
      this.analyser.getByteFrequencyData(this.frequencyData);
      for (let index = 0; index < bandCount; index += 1) {
        const startRatio = index / bandCount;
        const endRatio = (index + 1) / bandCount;
        const startFrequency =
          minimumFrequency *
          (maximumFrequency / minimumFrequency) ** startRatio;
        const endFrequency =
          minimumFrequency *
          (maximumFrequency / minimumFrequency) ** endRatio;
        const startBin = clamp(
          Math.floor(
            (startFrequency / nyquist) * this.frequencyData.length,
          ),
          0,
          this.frequencyData.length - 1,
        );
        const endBin = clamp(
          Math.ceil(
            (endFrequency / nyquist) * this.frequencyData.length,
          ),
          startBin + 1,
          this.frequencyData.length,
        );

        let peak = 0;
        let total = 0;
        for (let bin = startBin; bin < endBin; bin += 1) {
          const value = this.frequencyData[bin] / 255;
          peak = Math.max(peak, value);
          total += value;
        }
        const average = total / Math.max(1, endBin - startBin);
        levels[index] = clamp(
          (peak * 0.68 + average * 0.32) ** 0.72,
          0,
          1,
        );
      }
    }

    if (!this.playing || !this.score) {
      return levels;
    }

    const position = this.currentPosition();
    const frequencySpan = Math.log(maximumFrequency / minimumFrequency);
    for (const event of this.score.events) {
      if (event.startSeconds > position + 0.06) {
        break;
      }
      const eventEnd = event.startSeconds + event.durationSeconds;
      if (
        eventEnd <= position ||
        !this.enabledParts.has(event.partId)
      ) {
        continue;
      }

      const elapsed = Math.max(0, position - event.startSeconds);
      const remaining = Math.max(0, eventEnd - position);
      const envelope =
        Math.min(1, elapsed / 0.055 + 0.24) *
        Math.min(1, remaining / 0.12);
      const energy = clamp(
        event.velocity * this.getPartVolume(event.partId) * envelope,
        0,
        1,
      );
      const frequency = midiToFrequency(event.midi);
      const center =
        (Math.log(frequency / minimumFrequency) / frequencySpan) *
        (bandCount - 1);

      for (let index = 0; index < bandCount; index += 1) {
        const distance = index - center;
        const contribution =
          energy * Math.exp(-(distance * distance) / 2.8);
        levels[index] = clamp(
          Math.max(levels[index], contribution),
          0,
          1,
        );
      }
    }
    return levels;
  }

  stopNodes(partId = null) {
    for (const node of [...this.nodes]) {
      if (partId && node.partId !== partId) {
        continue;
      }
      this.stopNode(node);
    }
  }

  stopNode(node) {
    const now = this.context?.currentTime ?? 0;
    const sounding = node.startAt <= now && node.endAt > now;
    const stopAt = sounding ? Math.min(node.endAt, now + 0.018) : now;
    const gain = node.gain?.gain;
    if (sounding && gain?.cancelAndHoldAtTime) {
      gain.cancelAndHoldAtTime(now);
      gain.linearRampToValueAtTime(0.0001, stopAt);
    } else if (sounding && gain) {
      const level = gain.value;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(level, now);
      gain.linearRampToValueAtTime(0.0001, stopAt);
    }
    try {
      node.oscillator.stop(stopAt);
    } catch {
      // Already stopped.
    }
    this.nodes.delete(node);
  }
}
