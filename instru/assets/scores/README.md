# Score library

This folder holds the JSON needed by the website's notation viewer and player. MuseScore originals belong in `instru/private/scores/`, which Git ignores. The site build copies only the JSON entries listed in `index.json`.

To add a score, save its original in the private folder with a lowercase, hyphenated name. Add its `fileName` to the manifest's `scores` list, then run `npm run scores:index` from `instru/` with Node.js and PowerShell 7 installed. Review the generated JSON and manifest before publishing. Visitors can access the published notation and playback data.
