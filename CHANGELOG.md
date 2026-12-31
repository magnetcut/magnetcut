# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

## [0.1.11] - 2026-12-31

### Fixed
- On a Mac, a long export goes on with MagnetCut minimised, hidden or behind other windows. macOS
  put it to sleep after about eight minutes there, and the export could wait until the window
  was in front again.
- An export that gets stuck says so, rather than waiting for ever: it ends with an error, usually
  within a minute, and leaves no file behind. If it's MagnetCut's window that has stopped
  answering, a message offers to quit.
- Cancel ends a stuck export too.

## [0.1.10] - 2026-12-29

### Changed
- Captions: what's said after a pause of several seconds is no longer missed. Transcribing takes
  somewhat longer.
- The parts MagnetCut is built on are up to date: its window (Tauri 2.13), its graphics (wgpu 31)
  and, on Linux, what it uses of GTK, WebKitGTK and GStreamer. Some icons are drawn slightly
  differently.

### Security
- On Linux, the libraries MagnetCut talks to the system with (GLib's and D-Bus's) have the fixes
  for a known problem in each.

## [0.1.9] - 2026-12-06

### Fixed
- A portrait video's thumbnails on the timeline are as narrow as the video: they were stretched
  to 16:9.

## [0.1.8] - 2026-12-02

### Changed
- Agent mode holds up under load: up to 64 connections at once, the rest turned away, and a
  client that stalls is timed out. When its port is taken by another app it's served on a free
  one for the time being, so the settings already in an agent work again once the port is free.
- Settings gives the agents' token as the relay's environment, not in a command line that `ps`
  and the shell's history show. The plugin comes with the app and is refreshed at each Connect.
- The agents' listen tool measures loudness with the export's meter: integrated LUFS and the
  true peak.
- On macOS, the media you give MagnetCut is remembered file by file and opened when it's read,
  not all at launch, and forgotten with the projects that named it.
- MagnetCut's own files (settings, agents) are written whole; one that can't be read is set aside,
  not written over.
- Opening and saving a file no longer holds up the window while the disk works.
- The Linux packages are smaller: the debug information stays out of them.

### Fixed
- An audio clip's presets clear what they leave out: Off turns every effect off, and a preset no
  longer keeps the effects of the one chosen before it.
- A clip dropped just above an empty main track goes on the main track, not on a new track above
  it.
- An export, a project's thumbnail or an agent's look at the video could get the preview's picture
  when both were drawn at the same moment.
- A very long subtitle cue written into an MP4 is cut at a whole character: cut in the middle of
  one, it was no longer valid text (macOS and Linux).

### Security
- The window has a content security policy: it runs only MagnetCut's own files, and connects only
  to Hugging Face, Google Fonts and Sentry. It shows only MagnetCut's own pages, and only the
  editor may use the microphone.
- A project file can't make MagnetCut fetch anything: a library sound's web address is ignored,
  and on Windows a path to a network share (`\\server\share`), which connected there with your
  credentials, isn't read. Media is read from this computer's own disks.
- An agent may open and save only `.magnetcut` project files of 256 MB at most, and export only to
  a file the editor names.
- Crash reports write your home folder as `~` in every path, and Linux sends no native crash
  dumps, which hold the whole environment.
- Transcription runs its ONNX Runtime from the app's own files, not jsDelivr.
- A release no longer has the probe's test commands, and is built without any cache another
  workflow could have written.

## [0.1.7] - 2026-11-25

### Added
- Export says whether the video is encoded in hardware or in software, which is much slower, and
  Hardware-accelerated only, on by default, offers only the codecs encoded in hardware: the
  smallest file is HEVC on a Mac, not AV1, which takes hours at 4K.
- Details, beside the project's name: its title, who made it, the date, genre, description,
  comment, camera and place, written into every file it's exported to. Each offers what the clips
  say of themselves (an iPhone's: the day, the place and the camera); the place goes in only when
  you choose it.
- A notification, and the Dock icon bouncing, when an export ends while MagnetCut isn't in front.
- Export's Priority: Normal, Low or Background, which can be changed while an export runs (macOS
  and Windows).
- Settings → Agents connects Claude Code, Codex or OpenCode in one click. Settings is a page at a
  time now.
- Videos open with MagnetCut (Open With on macOS, the file manager on Linux), and project files
  open with a double click.

### Changed
- The export panel: one switch for Simple, Advanced and Fast; the summary and the file's size at
  the foot; the progress on the Export button. Closing the panel no longer cancels an export.
- A size limit is a limit, not a target: a film that would come out bigger is made smaller to fit
  it, and the panel says when it can't. The email size is 20 MB.
- Export progress goes by a tenth of a percent under 10%, with the time left; agents' exports
  report it too.

### Fixed
- AV1 at a bitrate keeps to it: a 4K video asked for 9 Mbit/s came out at 44.
- An agent's export to a .mkv or .webm file was an MP4 inside.
- Project thumbnails are no longer black.
- Off switches can be seen outside the editor, in the light theme and the dark.
- Deleting a project needs DELETE typed, as the dialog says.
- On Linux, the open and save dialogs show files with extensions in capitals (CLIP.MP4).
- On macOS 27, a file dropped from the Finder is used where it is.

## [0.1.6] - 2026-11-18

### Added
- On Linux, Settings → GPU acceleration: video is decoded and drawn on the graphics card only when
  it's on, and it's off by default. On older distributions it made MagnetCut crash while video
  played (Ubuntu 24.04 with Intel graphics). The preview's compositing stays on the GPU either way.

### Fixed
- Crash reports start as soon as you turn them on, rather than the next time MagnetCut opens, so a
  crash in the first session is reported. Native crash reports still start at the next launch.

## [0.1.5] - 2026-11-17

### Added
- Crash reports, off until you turn on Settings → Send crash reports: errors and crashes go to
  Sentry, with no project files or media attached (docs/CRASH_REPORTING.md). The App Store edition
  doesn't have it.

### Fixed
- On Linux, MagnetCut starts where the system has OpenSSL 4 (Ubuntu 26.10): it no longer looks
  for libssl.so.3, since OpenSSL is now built into the app.
- Exporting over a file that's there no longer deletes it when the export is cancelled or fails:
  the export is written beside it and takes its place only once finished. Export won't write
  over one of the project's own files.
- A voice-over take is kept when the disk fills while recording: it stops there, with what came
  before, and says so. Before, the whole take was deleted.
- ASS and SSA subtitles whose lines start with a letter English doesn't have, or have one right
  after a tag ("¿Qué?", "{\i1}Привет", "日本語"), open: they crashed the subtitle reader. So do
  other subtitle files that start with such letters.
- Record, cancelled during the 3-2-1 and pressed again, records one take: before, the first
  count-in carried on, and a take could go on recording while the panel showed it as stopped.
- Speak the subtitles sends a line once when several cues say it. A cue whose file was saved as
  "… 2.wav", because the first was taken out of the project, is found again: before, it was sent
  to the provider on every run. A cue with a control character in it no longer stops the run
  after the provider has been paid for it.
- A spoken cue sped up to fit plays all its speech when set back to normal speed: the last part
  was cut off, and the clip couldn't be made longer.

Projects and saving:
- The last changes are saved before another project opens, when the window closes and on Quit:
  up to a second of edits could be lost. A save that fails now says so and is tried again, and
  the project stays open rather than closing without it.
- Undo after opening another project no longer brings back the previous project's clips.
- Deleting the open project while it was being saved could bring it back. A duplicated project
  keeps the media whose files are missing.
- A video with no sound no longer shows the Audio tab after reopening the project.
- A project file that's damaged, or from a newer MagnetCut, is refused with a message instead of
  opening empty.
- The once-a-day update check no longer asks GitHub every hour when it fails.

Editing:
- Splitting a clip with a fade no longer fades both halves at the cut, and a cut made by an agent
  keeps the clip's keyframes, so a Hide region still follows the face after it, its fades and
  its transition.
- Redo after a split, paste or duplicate brings back the same clips, so the redos after it work.
- Slowing a clip down no longer runs it over the next one.
- Two transitions on a clip too short for both no longer overlap: they share it.
- A transition on a clip blended with Screen, Multiply or another mode keeps that mode, instead
  of jumping to Normal for the transition.
- Extract audio keeps the clip's audio effects, fades and transition crossfade.
- Undo of the first clip put on the timeline also puts back the canvas size and frame rate.
- A transition that's gone is no longer left selected, where Delete did nothing.

Export:
- Fast mode lists Hide regions first among what it leaves out, since what they hide shows, and
  says when the file's size or shape isn't the canvas's.
- Fast mode's conversion changes only the clips in the part converted.
- Copying the sound of an MKV or MPEG-TS file no longer fails part way: those are exported by
  the web view, which copies from any container.
- Reloading the window during an export stops it, deletes the half-written file and lets the
  computer sleep again.
- While Track, Find or a snapshot runs, the preview no longer flashes the frames it draws for
  them, where a hidden face showed.

Subtitles:
- Saved subtitles keep italic, bold, underline and ASS styles, and text such as "5 < 6" or
  "{note}" is kept as text rather than taken for markup.
- MicroDVD files are saved with their frame rate, so they reopen in time; one without a rate
  opens at the project's.
- SRT cues with no blank line between them, files with old Mac line endings, and UTF-16 with no
  byte order mark open properly.
- Changing a line's text in the line editor after a Shift no longer undoes the shift.
- Lining up the script works where the audio has stretches of digital silence, and in Chinese,
  Japanese, Thai, Lao, Khmer and Burmese. Lines are never timed to nothing, and two-point sync
  refuses marks that cross.
- Time the script runs Whisper once rather than twice.

Agents:
- A revoked agent, or agent mode switched off, ends the calls that were on their way, and those
  calls can no longer write files.
- Starting an agent while MagnetCut is open no longer opens a second copy of the app.
- A call made as the editor loads, or that timed out, no longer hangs or runs late; Stop after a
  tool finished reports what it did.
- Agents can't make clips overlap, put a clip on the wrong kind of track, or edit while a project
  is opening; a dry run leaves Redo and the canvas as they were; failed imports and unknown
  transitions are reported.
- The server answers only `127.0.0.1` and anything without the token with 401, and reads the
  `Bearer` scheme in any case.

## [0.1.4] - 2026-11-04

### Added
- Fades on audio clips: drag the diamond at either end of a clip along its volume line to fade
  in or out, or down to make a one-second fade; the dot at the edge sets the level it fades
  from or to (silence at the bottom). Double-click the diamond to take a fade off. The clip's
  Audio tab has the same in a Fades section.

### Changed
- The Audio tab's numbers are bars you drag, filled to their value, and the equaliser is a
  curve with its five bands as points to drag (the wheel on a mid one for its width). The
  compressor shows its curve.

### Fixed
- Dragging an audio clip's volume line no longer clears its effects and its mute.
- Export's "copy the source's sound" no longer copies a lone clip's sound without its effects.

## [0.1.3] - 2026-11-04

### Added
- Voice-over, a tab of its own: record from the microphone into a sound file, with Isolate the
  voice, or have the subtitles spoken, by this computer's own voices or, with your own key, by
  ElevenLabs or OpenAI. Keys are kept in the system's keychain and sent only to their own
  service. Speech a little longer than its cue is sped up to fit, pitch kept. A translated
  subtitle track is spoken onto a track of its own: a dubbed version, beside the original.
- A clip's sound cleaned up and shaped in its Audio tab: noise reduction, hum removal, low cut,
  equaliser, compressor, echo and reverb, with presets. Export's Loudness brings the file to
  -14, -16 or -23 LUFS.
- Clips made to match, for Fast mode: a "!" on the clips it can't join, which converts them
  into files that join (size, codec and frame rate of the others, in their colour). Replace
  media, from a clip's menu or by dropping a file on it. Fast mode mixes in the audio tracks,
  music and voice-over.
- Proxies, from the Media panel's menu: a large video converted small for a smooth preview;
  Export still reads the original.
- Show in Media on a clip, and in the desktop app Show in Finder (Explorer, or the folder on
  Linux).

### Changed
- The app's menu says MagnetCut, beside the logo, on the projects page and in the editor.
- The project's tab in the editor is Format (its frame, frame rate and background); Settings
  is the app's alone.
- Transitions are drawn as a bowtie, in the tab bar, on the timeline and in the menu.

### Fixed
- Video encoded by the system's web view on a Mac looked washed out in other players: WebKit's
  encoder writes limited range but says full range, and the file said so.
- A picture clip could come out blank when drawn right after it was brought in.
- A cancelled export left its partial file behind.

## [0.1.2] - 2026-11-03

### Added
- Fast mode in Export, for a computer with little CPU or memory, or to keep the original
  quality: the clips on the main track are copied out of their files instead of each frame
  being drawn and encoded again. No re-encoding starts each clip at the key frame before its
  cut; Smart Cut re-encodes only the few frames from each cut to the next key frame (H.264 and
  VP9), so clips start exactly where they're cut. Transitions, effects, text and the other
  tracks aren't in the file, and the panel lists what's left out before it starts.

### Fixed
- An update didn't install when no project was open ("No active project"): the project is
  saved first only when there's one.

## [0.1.1] - 2026-11-03

### Added
- Zoom to fit, beside the timeline's zoom slider: the whole timeline, every track, in view from
  its start.

### Fixed
- Transitions played in the preview as a plain cut when the incoming clip starts far into its
  file, as in a screen recording split in two: its frames weren't ready before the transition
  ended. Clips coming up are now readied a few seconds ahead.

## [0.1.0] - 2026-10-31

The first version: OpenCut's editor as a desktop app for macOS, Windows and Linux, with no
account, ads or telemetry.

### Added
- The desktop app, signed and notarized on macOS, with installers for Windows (NSIS, MSI) and
  Linux (deb, rpm).
- Updates: a check once a day, which can be turned off in Settings, and Check Now in Settings,
  About and the macOS menu. An update is installed only if it's signed with MagnetCut's key, and
  only when you say so; your project is saved first.
- About MagnetCut and Settings (appearance, updates), from the menu under the logo.
- Transitions between clips on a video track: Cross Dissolve, Dip to Black, Dip to White,
  Grayscale Dissolve, four wipes, Soft Wipe, Warp Wipe, Iris, Zoom, Shrink and Grow, in a
  Transitions tab that plays each on hover. Drag one onto a cut, press T for the cut nearest the
  playhead, or right-click a clip. Each has a duration, a position (before, centered on or after
  the cut), its own settings, and a crossfade of the clips' audio.
- Agent mode: Claude Code, Codex or another AI agent can use MagnetCut through MCP, in the
  window that's open. Switch it on in Settings, Agents (it's off by default), and add each agent
  by name: it gets its own token, shown once in the line to paste into Claude Code or Codex, and
  revoked there. It's served on this computer only. An agent can make and open projects, import
  files by their paths, read the project in a few lines, look at frames, edit it (cut, trim,
  move, delete, titles, transitions, stretches of time taken out), each batch of edits one step
  of Undo, hear it (the words with their times, the silences, the loudness in LUFS), find faces,
  plates and black bars, and export, never
  over a file unless it says so; a strip at the top of the window shows when one is at work,
  with Stop. For agents that speak MCP only on standard input and output, `magnetcut --mcp`
  relays to the app; `magnetcut call <tool>` makes one call from a shell; `--hidden` starts the
  app with no window.
- Projects as files: File, Open Project… and Save Project As… keep a project as a `.magnetcut`
  file, with its media where they are, to open again here or elsewhere.
- Each export says MagnetCut made it, with the version, in the field its container keeps for
  the program that wrote it: MP4's encoding tool, QuickTime's software, Matroska's and WebM's
  writing application and encoder tag. ffprobe and MediaInfo show it.
- Hide faces and plates: a region of the picture blurred, pixelated or covered in a colour, from
  the Adjustment tab's Hide section. Move and size it in the preview; Track follows what's in it
  through the shot, and Find faces and Find plates look for them on their own, with a small model
  downloaded once and run on your computer, each one found becoming a region that follows it.
  Check each one: a frame a region misses shows what it hides. Masks, on clips as on these
  regions, now take keyframes.
- On Windows, and on Linux with x264 and x265, Export keeps a constant quality (Quality,
  Constant) instead of aiming at a bitrate, as it does on Apple silicon.
- On Windows and Linux, Export makes MP4 films in H.264 or HEVC with the computer's own
  decoders and encoders (Media Foundation; GStreamer), drawing each frame on the GPU as it does
  on a Mac, instead of in the editor, wherever the sources are files on disk. On Windows and
  Linux, as on a Mac, the computer doesn't go to sleep while it exports. On Windows and
  Linux, as on a Mac, a clip's sound is copied as it is when the timeline plays it uncut, and
  subtitle tracks go in as timed text, which players show.
- Export has a Simple mode, open by default, that asks in everyday words where the film will
  be watched (any player, old TVs too; YouTube, TikTok and Instagram; the smallest file; a master
  file to keep or edit), how big the file may be, how sharp and smooth, and the sound, and picks
  the settings from that: H.264 only where old players need it, HEVC for uploads at the bitrate
  YouTube asks for, AV1 for the smallest, ProRes for a master on a Mac. Advanced is every
  setting, as before. Nothing is ever made bigger than it was made.
- The Adjustment tab: Color (exposure, contrast, highlights, shadows, saturation, vibrance,
  temperature, tint and hue), Vignette and Sharpen. Drop one on a clip to adjust it, or add it
  to the timeline to adjust everything beneath it; its sliders are in the properties panel.
- Export settings, as in HandBrake: MP4, MOV, MKV or WebM; H.264, HEVC, VP9 or AV1, whichever
  your computer can encode; quality as a level, a bitrate or a file size to fit in; a smaller
  size (4K down to 480p) and another frame rate; and the sound's codec, bitrate and stereo or
  mono. The panel says what it will make and about how big before it starts.
- Export presets: a few built in (Fast 1080p, Fits in 25 MB, Web 1080p and others) and your
  own. Export remembers the settings you used last.
- Crop on export, with Find black bars to take off letterboxing, and a size of your own.
- On a Mac, Export makes ProRes 422 and 422 HQ in QuickTime files, AV1 in MP4 (in software,
  slower than real time), and on Apple silicon keeps a constant quality in H.264 and HEVC
  (Quality, Constant) instead of aiming at a bitrate.
- A subtitle editor in the Captions panel: a subtitle track's lines listed with how fast they ask
  to be read, edited in place; shifted, converted from one frame rate to another, lined up with
  the speech in one click or synced on two lines, overlaps and durations fixed, and saved as
  SRT, WebVTT, ASS, SSA, SubViewer or MicroDVD. Paste a script and it's timed to the speech;
  type lines as it plays; snap them to speech and cuts; translate side by side.
- Export puts subtitles in the picture, in a track a player turns on and off, or both: as
  timed text Apple's players show in MP4 and MOV from the Mac's own export, WebVTT otherwise.
- Subtitle import opens WebVTT, SSA, SubViewer and MicroDVD files as well as SRT and ASS, in
  any text encoding (older files are often in a Windows code page).
- Export filters, as in HandBrake: deinterlace, denoise and sharpen. On a Mac, HDR footage is
  tone mapped to SDR as it's exported, instead of coming out flat and grey.
- Export copies a film's sound as it is, without re-encoding it, when the timeline plays that
  sound uncut and the container takes its codec (on by default; Audio in the export panel).

### Changed
- Speed changes that keep the pitch use a time-stretch of MagnetCut's own, in Rust, in place of
  soundtouchjs.
- Linux: the app turns on the WebKitGTK features it needs to keep projects, and importing a
  video it can't decode says which GStreamer packages to install.
- On macOS, Export decodes, draws and encodes natively, on the GPU with the Mac's own encoders,
  when the film is MP4 or MOV in H.264 or HEVC from files on disk. H.264 comes out in the High
  profile, which looks better for its size than the Baseline the web view's encoder makes.
- The desktop app reads imported media where it is on your computer instead of copying it into
  its own storage, so a file of any size can go in (on Linux that storage held 1 GB). That's
  files picked with Import, and on macOS files dropped on the window; a file moved or renamed
  is still found. If one is gone when a project opens, MagnetCut says which.
- Export in the desktop app asks where to save, starting in your footage's folder, and writes
  the file as it's made instead of keeping the whole film in memory first. When it's done, Show
  in Finder (or Explorer, or the file manager) takes you to it.
- Export mixes the sound as it goes, a few seconds at a time, instead of decoding every file
  whole first, so a long film's soundtrack no longer has to fit in memory. It also goes through
  the same limiter as playback, so it sounds as it did in the editor. The timeline's waveforms
  are read the same way, a piece at a time.

### Removed
- From OpenCut: accounts, the website, analytics, the bot check, the feedback form and the sound
  library, which needed its servers.

### Fixed
- A video could show a frame it had already left, in the preview and in an export made in the
  editor: always so when a clip played three times faster, or an export took every third frame
  (30 fps footage at 10 fps); now and then on a jump of three frames, or exactly where a frame
  starts. Each frame is now the one at that time.
- Exporting to MP4 on macOS stopped after a few frames and never finished. MP4 from the macOS
  app is now H.264 in its Baseline profile, the one the system's web view encodes properly.
- A video dropped on the editor outside the assets panel and the timeline opened in the
  editor's place, as in a browser. It's now imported, wherever it's dropped, and nothing
  dropped on the window can replace the app.

[0.1.11]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.11
[0.1.10]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.10
[0.1.9]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.9
[0.1.8]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.8
[0.1.7]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.7
[0.1.6]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.6
[0.1.5]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.5
[0.1.4]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.4
[0.1.3]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.3
[0.1.2]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.2
[0.1.1]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.1
[0.1.0]: https://github.com/magnetcut/magnetcut/releases/tag/v0.1.0
