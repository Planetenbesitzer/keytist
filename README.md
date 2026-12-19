# Keytist

English | [简体中文](README_zh.md)

[![GitHub Stars](https://img.shields.io/github/stars/Planetenbesitzer/keytist?style=flat&logo=github&label=Stars&color=007aff&labelColor=1d1d1f)](https://github.com/Planetenbesitzer/keytist/stargazers)

A local, Keynote-inspired presentation editor for scientific talks.

![Keytist demo with interactive gravity, live LaTeX input, and a 3D particle collision](doc/demo/keytist-demo-en.webp)

- **Edit equations in place.** Insert standalone or inline LaTeX and reopen its source any time.
- **Make slides interactive.** Import a complete HTML/CSS/JavaScript page to run animations and respond to input during a talk.
- **Save locally and publish to the web.** Keep an editable JSON file and export a single HTML file for browser playback.

## Run locally

Install **Node.js 20 or later**. Extract a [release ZIP](https://github.com/Planetenbesitzer/keytist/releases/latest) and use the supplied launcher, or build from source.

```sh
npm ci
npm run build
npm start
```

Open [http://127.0.0.1:4178](http://127.0.0.1:4178). Press **⌘S / Ctrl+S** to write an editable JSON file. Choose **Export → HTML** to publish a presentation with its interactions intact.

## Resume editing

Keytist remembers the slide, zoom, canvas position and selection for each file in the same browser. Reordering the deck keeps you on the same slide when its ID is preserved. Use **More → Go to last edit** to revisit a change. If both the draft and disk file changed, review the differences before switching versions. See the [session guide](doc/LOCAL_AGENT_API.md#resuming-an-editing-session).

## Export a talk

- **PDF** previews the selected slides. Standard PDF keeps text selectable and renders one sheet at a time with a locally installed Chrome, Chromium, or Edge. You can also use the browser’s print dialog.
- For **interactive slides**, pause the animation in the PDF preview and freeze the states you want. Each frame becomes a static image in the PDF. Use HTML to keep the interactions.
- **PPTX** offers an editable version and an image-only version. Use the latter to keep the layout on a computer without your fonts. Both omit embedded webpages and animations.

## Try the examples

The release ZIP includes the five-slide showcase in both languages: **English** ([editable JSON](examples/Introducing%20Keytist.json), [playback HTML](examples/Introducing%20Keytist.html)) and **中文** ([可编辑 JSON](examples/Keytist介绍样稿.json), [播放 HTML](examples/Keytist介绍样稿.html)). Download HTML to play it in a browser, or open JSON in Keytist to edit. See [example instructions and credits](examples/README.md).

## Work with an agent

A local agent can create or edit slides through JSON, HTML or the browser API. For research talks, start with [Scientific slides](SCIENCE_STYLE.md). See the [agent guide](AGENTS.md) and [API reference](doc/LOCAL_AGENT_API.md).

## License

Keytist is based on [PPTist](https://github.com/pipipi-pikachu/PPTist) by [pipipi-pikachu](https://github.com/pipipi-pikachu) and is licensed under the [GNU AGPL v3.0](LICENSE). See the [upstream README](doc/README.upstream.md) and [third-party notices](doc/THIRD_PARTY_NOTICES.md).

[Star history](https://www.star-history.com/?repos=Planetenbesitzer%2Fkeytist&type=date)
