# Third-party notices

The release ZIP of Offline Diagrams bundles the draw.io web application in the `webapp/` folder.
The repository itself does not contain it; `npm run fetch-drawio` downloads it from the official
draw.io releases (see `drawio.lock.json` for version and checksum).

Offline Diagrams is an unofficial integration and is not affiliated with, endorsed by or
sponsored by draw.io or JGraph. "draw.io" is a trademark of its respective owner. The name is
used here only to describe compatibility with the draw.io file format and editor.

## draw.io

- Source: https://github.com/jgraph/drawio
- Copyright © JGraph Ltd / draw.io AG
- License: Apache License 2.0 (full text in `LICENSE`)

The webapp is used unmodified except for the following changes made by
`scripts/fetch-drawio.mjs`:

- files that are not needed for an embedded, offline editor are removed (server code, unminified
  sources, cloud integrations, unused UI languages)
- `js/PreConfig.js` and `js/PostConfig.js` are replaced to switch off all remote services

## Diagram templates (`webapp/templates/`)

- Copyright © JGraph Ltd / draw.io AG
- License: Creative Commons Attribution 4.0 International (CC BY 4.0), full text in
  `webapp/templates/LICENSE`

## Icon sets and stencil libraries (`webapp/img/`, `webapp/shapes/`, `webapp/stencils/`)

Licensed under the terms in the `LICENSE` file of each folder. Among other things, these terms
prohibit using the icons and stencils in or for Atlassian products without written permission.

## libavoid-js (`webapp/js/libavoid-js/`)

- Source: https://github.com/Aksem/libavoid-js (WebAssembly build of libavoid, Adaptagrams)
- License: GNU Lesser General Public License 2.1, full text in `webapp/js/libavoid-js/LICENSE`

## Other libraries bundled with draw.io

draw.io ships further open-source libraries in `webapp/js/`, `webapp/math4/` and `webapp/mxgraph/`,
for example jQuery, JSZip, DOMPurify, CryptoJS, spin.js, Rough.js, perfect-freehand, Mermaid, ELK
and MathJax. Each is distributed under its own license. Its copyright and license notices are
kept in the respective files as shipped by draw.io.
