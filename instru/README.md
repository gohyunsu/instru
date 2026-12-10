# Instru, in the margins

A personal archive of Hyunsu Go, who joined Instru as part of its 18th cohort and sings tenor in the club at Seoul National University. The public site is in English and is hosted with GitHub Pages.

Use English for navigation, interface text, and descriptions. Official titles and score lyrics appear in their original language where appropriate.

## What is here

- An overview of Instru's concert season, Hyunsu's performances, and a date-grouped gallery.
- Twelve watercolor reinterpretations of private source photographs.
- A live pitch checker and a browser-based MuseScore rehearsal player.

The original photographs live in `assets/photos_raw/` **only on the local machine**. That path is Git-ignored. The site build copies only an explicit allowlist into `dist/`; it never copies source photos. Only `assets/illustrations/*.webp` is published.

## Structure

```text
index.html                 Archive and practice room
styles/archive.css         Responsive archive design
styles/tools.css           Pitch and score tool styling
src/archive.js             Gallery and photo carousels
src/app.js                 Practice room interface
src/musescore-parser.js    MuseScore timing, notation, ties and slurs
src/score-notation.js      Beat-spaced score view
src/score-player.js        Web Audio playback and part mixer
assets/illustrations/      Public watercolor illustrations
assets/scores/             Published practice data and its library index
private/scores/            Local MuseScore originals (ignored by Git)
scripts/build-site.js      Public-file allowlist
```

## Run locally

From the `instru/` directory, use Node.js 22 or newer:

```sh
npm test
npm run check
npm run build
python -m http.server 4173 --directory dist
```

Open `http://localhost:4173/`. The pitch checker requires a secure context and microphone permission. It starts only when the Pitch check tab is opened. A held reference-note button sustains the tone until released.

## Score playback

The built-in library loads published JSON containing the score data needed for practice. The published data is accessible to site visitors. The original MuseScore files stay local, and the player can open local files directly in the browser.

The player reads `.mscz` and `.mscx` files in the browser. It supports notes, rests, chords, dots, tuplets, ties, simple slur phrasing, tempo changes, and measure-level time and key changes. The practice view separates written notes from played notes so a tie keeps both noteheads visible while the audio sustains. Clefs, including octave treble clefs, appear at the beginning and where the source changes clef. Horizontal spacing follows the beat, with more room for dense lyrics and measure headers. Select a part name to view its notation, and use Mute and volume to mix the vocals. Only sung parts are shown in the rehearsal player. MuseScore originals retain any percussion staff. Notes that lead directly into a different pitch are blended across the boundary, written rests stay silent, and the next repeat is scheduled before the current pass ends. Part gain runs from −15 to +10 dB, with a separate mute button. Audio goes to the normal browser output, so the device's media volume still controls the final level.

This is a rehearsal view rather than a complete MuseScore renderer or MuseSounds replacement. Complex articulations, repeats, and instrument samples may differ from MuseScore itself.
