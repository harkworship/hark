# Third-party notices

Hark's own code is MIT licensed (see [LICENSE](LICENSE)). The installers also carry models, libraries, text and fonts made by other people, each under its own terms. This file lists them. The installers include it, together with [NOTICE](NOTICE), the full Gemma terms in [licenses/gemma-terms-of-use.txt](licenses/gemma-terms-of-use.txt) and `licenses/dependencies.txt`, which `bun run collect:licenses` builds from every Rust crate and npm package that goes into the app.

## Models

**EmbeddingGemma-300M** by Google, as the 4-bit ONNX export from [onnx-community/embeddinggemma-300m-ONNX](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX). Hark uses it, unmodified, to find verses by meaning. Gemma is provided under and subject to the Gemma Terms of Use found at [gemma.ai/resources/terms](https://ai.google.dev/gemma/terms). By using Hark you agree not to use Gemma for anything the [Gemma Prohibited Use Policy](https://ai.google.dev/gemma/prohibited_use_policy) forbids, or in breach of the law. The verse vectors that ship with Hark are the model's output.

**Whisper large-v3-turbo** by OpenAI, MIT licence, in the ggml q8_0 conversion from [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp). Installers don't include it. Hark downloads it when the operator turns on speech on this computer.

## Libraries

**NDI** runtime, © Vizrt NDI AB, under the [NDI SDK License Agreement](https://ndi.link/ndisdk_license). The installers include it in the `ndi` folder with NDI's licence, its third-party notices and `EULA-NDI.txt`, the terms you accept by using it. You may not modify, reverse engineer, decompile or disassemble it. NDI® is a registered trademark of Vizrt NDI AB. Hark is not made or endorsed by NDI.

**whisper.cpp and ggml**, © The ggml authors, MIT licence. Compiled into Hark for speech recognition.

**ONNX Runtime**, © Microsoft Corporation, MIT licence. Runs the embedding model.

Every other Rust crate and npm package that ships in Hark is listed with its licence text in `licenses/dependencies.txt`. All are under permissive licences (MIT, Apache-2.0, BSD, ISC, Zlib, Unicode-3.0 and similar). A few are MPL-2.0 (cssparser, eotrs, option-ext and others). Hark uses them unmodified, and their source is on crates.io and npmjs.com.

## Bible text

**King James Version.** Public domain in most of the world. In the United Kingdom the Crown holds the rights, administered by Cambridge University Press.

**Reina-Valera 1909** (SpaRV) and **J.N. Darby French 1885** (FreJND). Public domain.

**Bíblia Livre** (PorBLivre). Copyright © Diego Santos, Mario Sérgio and Marco Teles, [Creative Commons Attribution 3.0 Brasil](https://creativecommons.org/licenses/by/3.0/br/). [sites.google.com/site/biblialivre](https://sites.google.com/site/biblialivre/).

The Bible packs Hark offers to download from [harkworship/hark-packs](https://github.com/harkworship/hark-packs) list their own licence in its `catalogue.json`.

**Cross references** from [openbible.info](https://www.openbible.info/labs/cross-references/), [Creative Commons Attribution](https://creativecommons.org/licenses/by/4.0/).

## Hymns

**Seventh-day Adventist Hymnal** (1985), © Review and Herald Publishing Association. Many of its words and tunes are still in copyright, held by their authors and publishers. Hark includes it while we ask the publishers for permission. The text comes from [ariseforgod/adventist_hymnal](https://github.com/ariseforgod/adventist_hymnal).

**Popular Hymns.** Public domain hymns, taken from the [Open Hymnal Project](http://openhymnal.org/) and Project Gutenberg hymnals.

Projecting a hymn or song that is still in copyright in a service usually needs a licence such as CCLI or OneLicense. That stays the church's responsibility, as it is with any presentation software.

## Fonts

The fonts in `public/fonts` (Abril Fatface, Archivo Black, Arimo, Caladea, Carlito, Cormorant Garamond, Instrument Serif, Libre Caslon Text, Source Serif 4 Display, Tinos) each come with their licence file beside them. The interface fonts (Geist, Inter, Source Serif 4, Barlow Condensed) come from Fontsource under the SIL Open Font License 1.1 and are listed in `licenses/dependencies.txt`.

## Hark started as Rhema

Hark is a fork of [Rhema](https://github.com/openbezal/rhema), © 2025 OpenBezal, MIT licence. Their notice stays in [LICENSE](LICENSE).
