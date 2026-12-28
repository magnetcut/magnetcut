<p align="center"><img src="docs/images/icon.png" width="128" alt="MagnetCut icon"></p>

<h1 align="center">MagnetCut</h1>

A video editor for macOS, Windows and Linux that keeps everything on your computer. Free and
open source: no account, no ads. Crash reporting is optional and off by default.

<p align="center"><img src="docs/images/editor.webp" width="900" alt="The MagnetCut editor with a video on the timeline"></p>

## Download

- **[Download for macOS](https://github.com/magnetcut/magnetcut/releases/latest/download/MagnetCut.dmg)**:
  macOS 13 or later, Apple Silicon and Intel; signed and notarized by Apple.
- [Download for Windows](https://github.com/magnetcut/magnetcut/releases/latest/download/MagnetCut_x64-setup.exe):
  Windows 10 and 11, 64-bit. The installer isn't signed yet, so SmartScreen asks before it runs
  the first time (More info, then Run anyway).
- [Linux packages](https://github.com/magnetcut/magnetcut/releases/latest): deb and rpm, 64-bit.

These are always the latest release; [CHANGELOG.md](CHANGELOG.md) has what changed in each. The
app updates itself when you say so. The Mac App Store edition is in testing (TestFlight).

## What it does

- A timeline for video, audio, images, text and stickers, with effects, masks, keyframes, speed
  changes and colour adjustments (exposure, contrast, saturation, vignette and more).
- Transitions between clips (dissolves, dips, wipes, slides, zooms), with audio crossfades.
- Export that does HandBrake's job: MP4, MOV, MKV or WebM in H.264, HEVC, VP9 or AV1 (and
  ProRes on a Mac); quality as a level, a bitrate or a file size to fit in; size presets, crop
  with the black bars found for you, frame rate; deinterlace, denoise and sharpen; presets of
  your own. A Simple mode asks in everyday words. It decodes, draws and encodes on the GPU with
  the system's own decoders and encoders: H.264, HEVC, ProRes and AV1 on a Mac, H.264 and HEVC
  in MP4 on Windows and Linux.
- A subtitle editor: SRT, WebVTT, ASS, SSA, SubViewer and MicroDVD, in any text encoding;
  synced to the speech in one click, or timed as you type while it plays; burned into the
  picture or embedded as a track on export.
- Captions from speech, transcribed on your computer (Whisper).
- Media is read where it is on your disk, not copied, so a file of any size goes in.
- Agents can edit for you: Claude Code, Codex, OpenCode or any MCP client reads the timeline,
  cuts, trims, adds titles and transitions, looks at frames, listens and exports, in the window
  you have open, where you watch every change and can stop it. See [Agents](#agents).

Planned:

- The Mac App Store edition. [docs/PLAN.md](docs/PLAN.md) has the decisions and the order.

## Privacy

Your projects and media stay on your computer, and MagnetCut has no servers. It goes online when
you use something that needs it: a font from Google Fonts, a transcription model from Hugging Face
(once), and a face or plate detection model from Hugging Face (once). If you choose ElevenLabs or
OpenAI to speak the subtitles, their text goes to that service with your own key; your computer's
own voices send nothing.

Crash reports go to Sentry only if you turn them on: the app asks once, and Settings, Privacy
changes it. Your projects and media are never attached, but an error's message, or the fragments
of memory in a native crash report (macOS and Windows), can contain some of what you were working
on. [docs/CRASH_REPORTING.md](docs/CRASH_REPORTING.md) has the details, and the
[privacy policy](https://www.salamacchine.it/apps/magnetcut/privacy/) the rest.

The desktop app also checks once a day whether there's a new version, by downloading a small file
from GitHub; Settings turns that off. An update installs only when you say so, and only if it's
signed with MagnetCut's key.

Agents (off until you switch them on) reach MagnetCut on this computer only, each with its own
token; what they send to their own services is up to them.

## Agents

Settings, Agents: switch on Let agents use MagnetCut, then Connect next to Claude Code, Codex or
OpenCode. MagnetCut adds itself to that agent with a token of its own (for Claude Code, the
MagnetCut plugin, with a skill on editing with it). Then ask the agent, for example: "open my
latest MagnetCut project, take out the silences and export it for YouTube". Disconnect takes it
out again, and its token stops working at once.

The Claude Code plugin by hand:

```
/plugin install magnetcut --marketplace magnetcut/magnetcut
```

It asks for the token: in Settings, Agents, add an agent under Other agents, which shows it
once. Any other MCP client: Other agents gives the lines to paste. MCP is served on 127.0.0.1
only, never to the network, and only while the switch is on. More in
[docs/AUTOMATION.md](docs/AUTOMATION.md).

## Run it from source

You need [Bun](https://bun.sh), and [Rust](https://rustup.rs) with the WebAssembly target and
wasm-pack: the editor's core is Rust (below).

```sh
rustup target add wasm32-unknown-unknown && cargo install wasm-pack   # once
bun install
bun run build:wasm # the Rust core, as WebAssembly (bun dev:web and build:web do it too)
bun dev:web        # the editor at http://localhost:3000
bun test
bun run build:web  # the static app, in apps/web/out
```

The desktop app also needs the Tauri CLI (`cargo install tauri-cli`):

```sh
cd apps/desktop
cargo tauri dev     # the editor in a window, reloading as you edit
cargo tauri build   # the installers, in target/release/bundle
```

After adding or updating a dependency, `bun run licenses` checks that its licence can ship and
updates the notices in About (`apps/web/public/acknowledgements.txt`). CI checks the licences, and
a release that the notices are current.

Releases are made as [docs/RELEASING.md](docs/RELEASING.md) says.

### The Rust core

`rust/` holds the platform-independent core (GPU compositor, effects, masks, time). The web app
uses it as WebAssembly: `rust/wasm` exports it, and `packages/wasm` (the `magnetcut-wasm`
package) builds it with wasm-pack, which Turborepo runs before the web app's dev server and build
whenever `rust/` changed. While you edit it, `bun dev:wasm` (with `cargo install cargo-watch`)
rebuilds on every change.

## Contributing

See [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## Licence

MagnetCut is licensed under the [GNU AGPL 3.0](LICENSE), with an additional permission under its
section 7 to distribute it through app stores; [CONTRIBUTING.md](.github/CONTRIBUTING.md#licence)
has its text, and contributions come on the same terms.

It's based on [OpenCut](https://github.com/OpenCut-app/opencut-classic), copyright 2025-2026
OpenCut, under the MIT licence ([licenses/OpenCut.txt](licenses/OpenCut.txt)). MagnetCut isn't made,
sponsored or endorsed by OpenCut.
