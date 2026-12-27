# Local documents and agent access

The editor runs locally. Its native document is readable JSON, using the upstream
`title`, `width`, `height`, `theme`, and `slides` fields. An additional
`embeddedFonts` array carries imported font bytes inside the same document:

```ts
type EmbeddedFont = {
  id: string
  family: string
  name: string
  mime: string
  dataUrl: string
}
```

Images uploaded from disk and imported fonts travel with the JSON. External image
URLs and media URLs still require their original resource. System font names in
native JSON still require that font when editing; publishing HTML now reads and
embeds the available font bytes separately without modifying the original JSON.
Equations preserve their editable LaTeX and
rendered SVG. Unrecognized top-level metadata fields are retained when loading,
editing, and saving a native document.

## Browser API

Wait for `window.keynoteLocal` or the `keynote-local:ready` event. API version is 1.0.

These API names, browser storage keys, `slide-studio-*` export markers and
`X-SlideStudio-*` local-save headers are retained compatibility identifiers.
The application and release are named Keytist; do not rename these identifiers
when using or extending the existing format.

```js
const studio = window.keynoteLocal
const document = studio.getDocument() // Detached JSON data, safe to edit.
document.title = 'My research talk'
document.slides[0].elements[0].left = 80
await studio.loadDocument(document) // Also accepts a JSON string; resets undo.
await studio.flush() // Resolve only after an IndexedDB commit.
```

`setDocument` is an alias for `loadDocument`. Loading validates the input before
replacing the current document. It rejects invalid dimensions, missing theme
fields, duplicate slide or element IDs, invalid geometry, and invalid embedded
font data. Failed validation leaves the current document intact.

### Resuming an editing session

For an edit to the same presentation, keep existing slide and element IDs.
The editor first resolves a page by ID. If it disappears, it checks for a
unique content match, a surviving neighbor and finally a valid nearby index.
A new, unrelated deck starts on the cover. Position records stay in this
browser profile and origin. They never become part of JSON or an export.

```js
const revised = studio.getDocument()
revised.slides.reverse()
await studio.loadDocument(revised, { preserveView: true })
studio.selectSlide(0) // Inspect without moving the user's saved position.
studio.selectSlide(revised.slides[1].id, { remember: true }) // Deliberate handoff.
```

Without options, `loadDocument` resumes a matching title and substantially
overlapping slide IDs when restoration is enabled. Pass `{ preserveView: false }`
for a new deck, or `{ slide: idOrZeroBasedIndex }` for an explicit target.
As before, whole-document loads reset history and clear file bindings. A view
match never conveys write access. Prefer `updateElement` for small changes.
Only use `remember: true` when the user wants to move their editing position.

On startup and on returning to the editor, Keytist checks the bound JSON where
read access permits. It can adopt a changed, related file when the local draft
is clean. `getStatus().dirty` tracks content changes relative to the opened or
saved file. `pending` refers to browser storage. If `conflict` is present,
leave the choice of version to the user. Opening the disk version discards
the draft without creating a backup. Save As writes the draft to a separate
file and continues editing that copy. Canceling the picker keeps the conflict
open. Existing backups from 2.7.0 remain available under More.
If `reconnect` is true, reconnect
or open the original JSON again. A plain file-input selection cannot be
reread automatically. Without native handles, same-name files with identical
slide IDs cannot always be distinguished.

For a small edit, preserve the existing undo history:

```js
const slide = studio.getDocument().slides[0]
await studio.updateElement(slide.id, slide.elements[0].id, {
  left: 100,
  top: 120,
})
studio.selectSlide(slide.id) // Also accepts a zero-based index.
studio.getSelection() // { slideIndex, slideId, elementIds }
```

`updateElement` retains the original element ID. Its `content` property for text
boxes is the upstream rich-text HTML string. Layout values use document pixels;
the default slide is 1000 × 562.5. LaTeX elements carry their original `latex`
source; see the upstream element schema in `src/types/slides.ts` for every field.

```js
const unsubscribe = studio.subscribe(document => {
  // Called after changes. Consumers receive detached document data.
})
unsubscribe()
studio.getStatus() // Local persistence state and last-save timestamp.
await studio.newDocument() // One blank slide with the local default theme.
```

`studio.download()` immediately downloads the current JSON document.
`await studio.save()` writes back to the native file opened in this session when
the browser supports File System Access. Opening a JSON file uses its filename
without `.json` as the document title, even if the JSON carries an older title.
API `loadDocument` calls continue to use the supplied title. Native handles are
kept in browser storage for reloads; if a previous handle cannot be restored,
Save asks the user to choose the target again instead of switching files.
With no opened native handle, the local
Keytist server saves into its configured default output directory without a
picker. Fresh installations use `~/Documents/Code/keytist/output`; existing
installations keep their original path, including the legacy
`~/Documents/Code/SlidesStudio/output`. The rename does not move documents or
reset settings and save credentials. The returned server
result contains `fileName`, `path`, `fileKey`, and `revision`. Repeated saves and
browser reloads keep that binding; changing the document title does not rename
the bound file. Opening or creating another document clears the binding. Binding
metadata lives only in browser IndexedDB and is not added to the user's JSON.

Native file handles also retain the SHA-256 of the exact file bytes read or last
saved. Save compares that version before writing and again before committing
the temporary native stream. External edits stop the save without replacing the
file or discarding the editor's current content; use Save As for a new target.
The baseline survives reloads and detects changes even when size and timestamp
are unchanged. Legacy handles without a recorded version require the target to
be selected again instead of silently accepting the current disk file.

![External changes block native JSON overwrites](images/native-file-conflict.jpg)

New files with an existing name receive a distinct filename. Rewriting a bound
file checks its previous content revision; if another program changed that file,
Save reports the conflict and preserves the external file. A known local server
error is reported instead of silently sending the file to Downloads.
Generated JSON filenames are limited to 240 UTF-8 bytes without splitting Chinese
characters or emoji. This affects only the filename; the document title remains
unchanged.

`await studio.save({ saveAs: true })` chooses a new native target. In a standalone
static build without the local save API, ordinary Save retains the native picker
or browser-download fallback.
A native file picker requires a real user click. On the local Keytist
server an unattended agent can call `await studio.save()` to write the configured
output directory. In a standalone build it can instead use `getDocument()` and
write JSON through its filesystem tool, or use `download()` through browser
automation.

Agents may also edit a saved JSON directly and open that file in the editor.
Use the browser API when inspecting or changing the currently visible document.
No account or cloud document service is involved.

## Timeline reveals

For a left-to-right reveal, give each element an entry in `slide.animations`
with a unique `id`, its `elId`, `type: 'in'`, `effect: 'wipeRight'` and a
`duration` in milliseconds. Set the first trigger to `click` and subsequent
triggers to `meantime` to reveal a horizontal arrow and its labels with one
moving edge. The first wipe sets the duration for the group. Use another
`click` to pause at a milestone, or `auto` to continue after the previous group.
The moving tip applies to straight left-to-right arrows with a single end marker.
The editor and newly exported HTML play timeline slides. HTML pages without a
wipe retain their previous navigation. Print and PPTX show static objects.

## Inline equations in native text

While editing a text box or shape text, place the caret between words and use
the toolbar's equation button, Option+Command+E (⌥⌘E) on Mac, or Ctrl+Alt+E.
An active IME candidate is committed before the formula dialog opens. Moving
focus to the toolbar retains the caret while the same unchanged text object
is selected; selecting another object or slide discards that insertion point.
The equation stays in the text flow and follows the surrounding font size and
color. Double-click it
to edit its LaTeX. Outside text editing, inserting an equation retains the
existing independent vector-object behavior.

Native `text.content` and `shape.text.content` use the marker
`span[data-inline-math][data-latex]`. Agents can supply only the LaTeX source:

```js
await studio.updateElement(slide.id, textBox.id, {
  content: '<p>Energy <span data-inline-math="1" data-latex="E=mc^2"></span> in the text.</p>',
})
```

Escape attribute values when constructing HTML, including `&` and quotes in the
LaTeX. Loading or updating native content rebuilds the inline SVG from
`data-latex`; a supplied SVG is not authoritative. Surrounding rich-text marks
provide typography, and the generated SVG uses relative dimensions and inherited
color. JSON saves retain the LaTeX source and full editable document. Published
HTML retains the displayed text/SVG; select **保留重新导入编辑能力** when exporting
to include the native document and restore editable text and equations on import.

HTML and PDF retain the native text/SVG rendering. In a standard PPTX export,
each text layer containing inline equations becomes one high-resolution
transparent picture so its formulas, surrounding text, and line wrapping stay
together. That text layer is not editable as PowerPoint text. Unaffected text
layers and underlying shapes remain native PowerPoint objects. Independent
equation objects are unchanged.

## Native video

Use **Media → Video → Upload video**, or paste/drop a video file. The editor
embeds local files before insertion so undo history, JSON, and browser autosave
all retain the video. Each video must be nonempty and at most 50 MiB;
base64 adds about one third to its stored size. MP4 and WebM are common choices;
actual codec playback depends on the browser. The server's 200 MiB limit applies
to the entire saved document, including all embedded media and fonts.

A native `video` element uses the usual ID/geometry fields plus a nonempty `src`,
boolean `autoplay` (defaults to `false`), and optional `ext` and `poster`. Supply
a data URL for portable/offline video; remote URLs stay external. Older live
`blob:` sources are embedded on save. Expired sources reject the save and leave
the previous file and autosave intact; reimport the original video to recover it.
PPTX import also embeds its video bytes before applying the imported slides.

## Native audio

Use **Media → Audio → Upload audio**, or paste/drop an audio file. The editor
embeds local files as `data:audio/...;base64,...` before insertion so undo history,
saved or downloaded JSON, and browser autosave all retain the sound.
Each local audio file must be nonempty and at most 50 MiB;
base64 increases its stored size by about one third. MP3, WAV, M4A, and OGG are
common choices; actual codec playback depends on the browser.

A native `audio` element uses the usual ID/geometry fields plus `src`, `color`,
`loop`, `autoplay`, and optional `ext` (for example `wav`). Missing `loop` and
`autoplay` normalize to `false`; `src` must be a nonempty string. Supply a data URL
for portable/offline documents. Remote URLs remain external. Do not persist
`blob:` URLs yourself: saving can embed an older URL only while its original
browser session still owns the bytes. If that URL has expired, saving fails
without overwriting the previous file; reimport the original sound to recover it.

The player supports play/pause, seek, volume, looping, and per-slide autoplay.
Leaving the slide stops playback. If the browser blocks autoplay, the player
reports it and keeps a manual play control. Unsupported or missing audio is
reported instead of displaying a false playing state.

HTML export retains native audio. PPTX embeds native audio when **Ignore media**
is disabled (it is enabled by default); PDF and image exports have no sound.
Audio imported from PPTX is embedded before the imported slides enter the editor.
This is per-element/per-slide playback, not a synchronized media timeline or
continuous soundtrack across slides.

## Automatic slide numbers

The toolbar's **文本框 → 自动页码…** dropdown or **⋯ → 自动页码…** menu
applies native automatic footer text to the document. The default counts the cover as page 1 but hides its footer, so the
second slide displays 2. New or copied slides inherit an existing automatic
footer; adding, deleting, reordering or restoring slides recalculates numbers
and cover visibility. Existing documents are unchanged until numbering is applied.

```js
await studio.setAutomaticPageNumbers({
  start: 1,
  format: 'number', // 'number', 'twoDigits', or 'fraction'
  hideOnFirst: true,
})
// Optional second argument: opt in to converting existing numeric footers.
await studio.setAutomaticPageNumbers({ start: 1, format: 'twoDigits', hideOnFirst: true }, true)
await studio.removeAutomaticPageNumbers()
```

These operations retain undo history and flush the updated local document.
`start` is an integer from 0 to 999999. `fraction` displays the current number
and the final number, for example `2 / 12` with the default start. The optional
conversion reuses a matching numeric footer's geometry, typography and ID; other
text is left intact. Removing automatic numbers deletes only still-marked fields.

An automatic number is a native `text` element carrying this additional property:

```ts
autoPageNumber?: {
  start: number
  format: 'number' | 'twoDigits' | 'fraction'
  hideOnFirst: boolean
  hidden?: boolean // Derived from physical slide order; do not set manually.
}
```

`content` remains ordinary rich-text HTML with the current number materialized.
Loading and saving native documents normalize that value, so files remain readable
without executing JavaScript. A `textType: 'footer'` alone does not enable automatic
numbering. Position, font, size and color can be edited normally without losing
automation. Changing the visible text through `updateElement` or the text editor
detaches only that field and preserves its new text and styling. Changing only
rich-text formatting retains automation. Hidden cover numbers cannot be selected
through the canvas, layer list or Tab navigation.

JSON and editable HTML retain the automatic field metadata. Playback HTML, PDF,
images and PPTX display the current number, omitting the hidden cover footer.

## Complete HTML pages

An HTML page is stored as `slide.html = { source, width?, height?, left?, top?, scale? }` beneath the
slide's native `elements`. `source` retains the complete HTML, CSS, and JavaScript.
The optional dimensions describe the page's own viewport; it scales uniformly to
fit the slide and stays centered. Without those dimensions it follows the slide.
`left` and `top` offset that complete fitted page in slide coordinates (default
zero); `scale` uniformly scales it around its top-left corner (default one,
range 0.05 to 10). These fields survive source edits, JSON round trips, thumbnails,
presentation and HTML publishing. Moving or resizing the outer page leaves its
own viewport and running JavaScript unchanged.

```js
await studio.importHtmlDocument(htmlSource, {
  mode: 'append', // Or 'replace' to open a new document and reset history.
  viewport: { width: 1280, height: 720 }, // Optional; applies to plain HTML only.
})
const id = studio.getSelection().slideId
await studio.updateHtmlSlideSource(id, updatedSource, { width: 1280, height: 720 })
// Omitting the third argument removes a previous viewport override.
await studio.updateHtmlSlideSource(id, updatedSource)
```

Appending and source edits retain undo history. Plain HTML imports as one whole
page; it is never automatically split into editable native objects. New exports
default to compact playback HTML, omitting the native editing backup. Selecting
**保留重新导入编辑能力** includes a `script#slide-studio-document` with
`type="application/json"` inside the expanded page; importing that export restores
the complete original document. Both modes deduplicate repeated embedded assets
and gzip the page into a self-contained loader, preserving the exact expanded
HTML, SVG and JavaScript. Import decompresses recognized compact exports as inert
data before reading their metadata; it does not run their scripts. Legacy
uncompressed exports remain supported. Playback-only HTML may be imported as one
whole HTML page within the ordinary per-page limit, without native object recovery.
Metadata import ignores a supplied viewport override. Appending a native document
with different slide dimensions or conflicting embedded fonts fails visibly;
use replace mode to preserve that document's original layout.

HTML runs in a separate opaque-origin iframe with `allow-scripts allow-forms`,
without access to the editor's DOM or CSS. Its pointer interaction is disabled in
the editor and thumbnails, and enabled in presentation mode. Frames expose
`data-ready="true"` after loading and painting. HTML source must be nonempty and
at most 25 MiB characters per slide; an imported metadata HTML envelope may be at
most 100 MiB characters. Recognized compact files are decoded under independent
512 MiB limits for the encoded file, decompressed payload and restored HTML;
their native document metadata may exceed the legacy envelope limit. The file
picker still accepts files up to 100 MiB. Playback-only imports retain the normal
25 MiB per-page limit. Invalid or oversized data leaves the current document intact.
Relative or external resources still need to be available to the browser; use a
self-contained HTML file for reliable offline presentation.

During presentation and HTML playback, unhandled navigation keys in embedded
pages also control the slideshow. Arrow keys stay with inputs, sliders, editable
text and page-specific widgets that handle them; Space/Enter still activate
focused buttons and links. Use PageUp/PageDown to change slides while a control
owns the arrows, unless the page explicitly consumes those keys. This playback
bridge does not change saved HTML, editing/PDF previews, or the iframe sandbox.

Playback frames also receive `message` events from `parent` with
`{ type: 'keytist:playback', active: boolean }`. Use this state to start audio on
the current slide and pause it when leaving or printing; editor, thumbnail and
PDF-preview frames do not activate playback. A page may send
`{ type: 'keytist:playback-ready' }` to request its current state. Autoplay is
delegated to presentation frames, but browser user-activation policies still
apply. Keep a manual mute/play control and preserve the user's mute choice.

## Native PDF export

For native-only slides the PDF panel previews a sheet with the selected margins
and one, two or three slides. Choose all slides, the current slide, or an inclusive
range. Original slide numbers remain unchanged. **Export PDF** uses the local
Keytist server and an installed Chrome, Chromium or Edge when available.
**Print** opens the browser's print dialog and also works on static deployments.

Each sheet is prepared separately. A temporary headless browser renders it with
scripts and external resources blocked. The editor combines the resulting PDF
pages locally and reuses identical image and font streams. Text stays selectable
and inline math retains its vector appearance. Exported elements keep HTTP(S)
links and jumps to slides in the selected range, including their position on
multi-slide sheets. Jumps outside the selection are omitted.
A transient failure retries only
that sheet once. Cancellation or a persistent failure discards the partial file.
Peak image decoding depends on one sheet. The document and compressed PDF pages
still occupy memory during export.

The local server reports this capability with `pdfSupported` in its configuration.
The renderer uses the same loopback, origin and session checks as file saving.
It accepts a static print sheet and returns PDF bytes. There is no public browser
export method. Use the editor controls for printing or exporting.

## Frozen-state PDF export

The PDF tab provides a separate interactive preview for documents containing
HTML slides. Adjust a webpage in this preview and choose **Freeze this frame**;
several states of one slide can be retained in capture order. Export includes
native slides in document order and uses the initial state for other webpages
without saved frames. The current preview is captured as displayed if it has no
saved frame. Preview interactions and frozen frames never alter the source JSON.

The resulting PDF contains high-resolution images, without scripts or font
packages. Existing browser fonts and CSS font assets are used only while
rendering the images; HTML publishing's portable-font checks are not invoked.
Text in this PDF is not individually selectable. Choose 2× or 3× resolution,
one to three frames per PDF page, and optional margins. A native-only document
retains its original vector print path and can opt into image PDF export.
Uncapturable cross-origin images, nested frames, or restrictive page policies
produce an error instead of an incomplete frame. The usual opaque HTML sandbox
is retained. Each export is limited to 300 frames with bounded bitmap sizes.

![Freezing several interactive states for PDF export](images/pdf-snapshot-export.jpg)

## Portable fonts in published HTML

HTML publishing automatically embeds Latin, Greek and math faces used by native
text and embedded HTML. It does not add CJK font libraries. Chinese characters
remain in the output and use the destination's fonts, so their appearance and
wrapping are not guaranteed across devices. Large CJK faces are identified by
Unicode coverage, including fonts with unrelated aliases. Existing fonts already
embedded in document metadata or HTML are preserved, and are outside the newly
packaged-font size report. English set in a CJK face is reported as outside the
automatic embedding scope rather than silently claiming portable typesetting.
It reads actual family/weight/style usage, validates Unicode coverage and OS/2
embedding flags, and carries complete selected faces. TTC collections are split by
`faceIndex`; SFNT tables are wrapped losslessly in WOFF, and WOFF2 remains WOFF2.
Repeated faces are deduplicated across slides by the compact HTML resource pack.
Fonts load before the player reveals content, and mobile text autosizing is
disabled. Antialiasing can still differ between browser engines.

An unavailable Latin font or an uncovered non-CJK character produces a visible
error naming the problem and cancels export. Non-CJK fallback faces can fill
missing characters; this produces a warning so authors can inspect the preview.
Publishing does not assume the destination has the selected Latin font. Import the
required font or choose an available bundled face to resolve the error. A font
package with an estimated encoded HTML cost of at least 5 MiB triggers a size
warning; fonts are retained when continuing.
The warning does not trigger automatic font replacement, rasterization or
subsetting. Preview/print-only fonts are accepted only in playback exports and
are rejected when embedding an editable document. Restricted or bitmap-only
outline fonts are not embedded.

The original document and its `embeddedFonts` are not rewritten by publishing.
Editable exports retain the original native JSON metadata, while their viewer
also carries its separate display fonts. Arbitrary JavaScript may introduce
additional text at runtime; use a carried family whose full charset covers that
text and declare any additional families in the source. Other external assets
inside an embedded page still require independent offline preparation.

Linked CSS is snapshotted in its original cascade position; `@import` conditions
are retained and relative URLs become absolute. Unreadable stylesheets and CSPs
that block embedded fonts or added inline styles stop export explicitly. Source
JavaScript is retained byte for byte. SVG images with text or `foreignObject`
must first have text outlined, become ordinary images, or use native text boxes;
their independent font contexts are not silently assumed portable. Native SVG
text and path-only formula artwork remain supported.

`node scripts/serve.mjs` generates `dist/local-fonts/catalog.json` before serving.
The catalog contains opaque font URLs, metadata and Unicode ranges, without
filesystem paths. Controlled file links expose only fonts found under the
platform font-directory allowlist. Font bytes are not duplicated on disk;
Windows can use same-volume hard links if symbolic-link permission is missing.
Catalog generation failures do not prevent native JSON saving. A running server
can serve a regenerated catalog immediately without restarting:

```js
import { generateLocalFontCatalog } from './scripts/font-catalog.mjs'
await generateLocalFontCatalog({ distDirectory: '/absolute/path/to/dist' })
```

Do not include `local-fonts` when copying or distributing a build. The share
packager excludes that directory at every level and checks the archive names.
Recipients generate their own catalog at startup. On a pure static deployment,
use bundled or imported fonts; missing system fonts are reported at export time.
Bundled WOFF2 metadata is stored in `src/configs/bundledFontMetadata.json`,
including font SHA256 hashes and Unicode coverage. It can be regenerated with
`scripts/generate-bundled-font-metadata.py` when FontTools and Brotli are present;
the running app and share package do not require Python.

## Persistence and file controls

The header provides Open, Save, and Save As. Keyboard shortcuts are
Command/Control+O, Command/Control+S, and Shift+Command/Control+S.

The complete current document automatically commits to the browser's
`KeynoteLocalDocuments` IndexedDB database after 350 ms without another edit,
and at least every 1.8 seconds during continuous editing. Reloading the same
local address restores that document and its active slide. The temporary undo
database is separate. Browser storage belongs to that browser profile and exact
local address; use JSON files for backups, portability, and version control.

The status indicator reports browser persistence. Its tooltip and the Save button
show the default output directory or last saved path when the local server is
available. Explicit Save creates or updates a JSON file; autosave does not
silently write into the user's filesystem.
If browser storage is unavailable or full, the indicator shows an error while
JSON file saving and downloading remain available.

For a controlled local server replacement, the updater may pass the current
session token through `STUDIO_SESSION_TOKEN` in the replacement process's
environment. It must be exactly 64 lowercase hexadecimal characters. The server
consumes the variable without writing it to disk or passing it to child
processes; normal starts still generate a fresh random token. Keep this token
in updater memory only, never in commands, logs, documents or release files.
Retain the same origin, output directory and settings `save-key` so existing
editors and file bindings remain valid during the replacement.

`SIGTERM` and `SIGINT` stop accepting new requests and close idle connections,
while active requests finish their save and response. Repeated signals do not
force-close active uploads. An updater should wait for the old process to exit;
if it remains busy, stop the upgrade instead of killing an in-progress save.
For rollback with open editors, retain a server version that supports the same
token handoff; an older server that ignores this variable will mint a new token.
