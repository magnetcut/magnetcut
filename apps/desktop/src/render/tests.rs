// The native export end to end, on this computer's own decoders, encoders
// and GPU (AVFoundation on macOS, Media Foundation on Windows, GStreamer on
// Linux): a film made here, decoded, then drawn into another. What only the Mac makes (ProRes,
// AV1, copied sound, subtitle tracks, HDR's tone mapping) is tested there.

use std::path::{Path, PathBuf};

use super::decode::{self, VideoReader};
use super::encode::Writer;
use super::frames::{Crop, FrameBuffer, Picture};
use super::settings::{
    Audio, AudioSettings, Container, FrameRate, SourceInfo, VideoCodec, VideoSettings,
};
use super::{Message, StartOptions, VideoFrame, Worker};

const FPS: FrameRate = FrameRate {
    numerator: 30,
    denominator: 1,
};

fn temporary(name: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!("magnetcut-render-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    directory.join(name)
}

/// Frame `i`'s grey: a level apart from each other frame's.
fn grey(i: usize) -> u8 {
    (i * 8) as u8
}

/// Adds a frame of that size, its BGRA pixels drawn by `draw`, row by row.
fn add_drawn(
    writer: &mut Writer,
    (width, height): (u32, u32),
    draw: impl FnOnce(&mut [u8], usize),
) -> Result<(), String> {
    let row = width as usize * 4;
    let mut pixels = vec![0; row * height as usize];
    draw(&mut pixels, row);
    let buffer = writer.pixel_buffer()?;
    buffer.write(&pixels, row)?;
    writer.add_frame(&buffer)
}

/// The blue, green and red of a decoded picture's pixel, as a share of its
/// width and height.
fn color_at(picture: &impl Picture, x: f64, y: f64) -> [u8; 3] {
    picture
        .read(|pixels| {
            let x = (f64::from(pixels.width) * x) as usize;
            let y = (f64::from(pixels.height) * y) as usize;
            let at = y * pixels.bytes_per_row as usize + x * 4;
            [pixels.data[at], pixels.data[at + 1], pixels.data[at + 2]]
        })
        .unwrap()
}

/// The middle pixel's blue, green and red.
fn middle(picture: &impl Picture) -> [u8; 3] {
    color_at(picture, 0.5, 0.5)
}

fn assert_grey(color: [u8; 3], level: u8) {
    for channel in color {
        assert!(
            channel.abs_diff(level) <= 6,
            "{color:?} isn't the grey {level}"
        );
    }
}

/// A second of 64×64 frames, each its own grey.
fn make_source(path: &Path) {
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 64,
        height: 64,
        bitrate: 2_000_000,
        quality: None,
        fps: FPS,
    };
    let mut writer = Writer::new(path, Container::Mp4, &video, None).unwrap();
    for i in 0..30 {
        add_drawn(&mut writer, (64, 64), |pixels, _| {
            for pixel in pixels.as_chunks_mut::<4>().0 {
                *pixel = [grey(i), grey(i), grey(i), 255];
            }
        })
        .unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn decodes_the_frames_it_encoded() {
    let path = temporary("source.mp4");
    make_source(&path);
    assert_eq!(
        decode::probe(&path).unwrap(),
        Some(SourceInfo {
            width: 64,
            height: 64,
            rotation: 0
        })
    );

    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (time, pixels) = reader.frame_at(0.5).unwrap().unwrap();
    assert!((time - 0.5).abs() < 1e-3, "{time}");
    assert_grey(middle(pixels), grey(15));
    // Between two frames, the one showing.
    let (time, _) = reader.frame_at(0.52).unwrap().unwrap();
    assert!((time - 0.5).abs() < 1e-3, "{time}");
    // Back, a seek.
    let (time, pixels) = reader.frame_at(0.1).unwrap().unwrap();
    assert!((time - 0.1).abs() < 1e-3, "{time}");
    assert_grey(middle(pixels), grey(3));
    // Past the end, the last frame.
    let (time, _) = reader.frame_at(5.0).unwrap().unwrap();
    assert!((time - 29.0 / 30.0).abs() < 1e-3, "{time}");

    // Opened late, the frame showing then.
    let mut reader = VideoReader::open(&path, 0.7).unwrap();
    let (time, _) = reader.frame_at(0.7).unwrap().unwrap();
    assert!((time - 0.7).abs() < 1e-3, "{time}");
}

#[test]
fn keeps_a_size_not_a_multiple_of_16() {
    // Coded in blocks of 16, as 80x48, and shown as it was made.
    let path = temporary("odd-size.mp4");
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 72,
        height: 40,
        bitrate: 1_000_000,
        quality: None,
        fps: FPS,
    };
    let mut writer = Writer::new(&path, Container::Mp4, &video, None).unwrap();
    for _ in 0..10 {
        add_drawn(&mut writer, (72, 40), |pixels, row| {
            // White along the last row, the rest black.
            pixels[row * 39..].fill(255);
        })
        .unwrap();
    }
    writer.finish().unwrap();
    assert_eq!(
        decode::probe(&path).unwrap(),
        Some(SourceInfo {
            width: 72,
            height: 40,
            rotation: 0
        })
    );
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (_, picture) = reader.frame_at(0.1).unwrap().unwrap();
    let size = picture
        .read(|pixels| (pixels.width, pixels.height))
        .unwrap();
    assert_eq!(size, (72, 40));
    let (last, above) = (
        color_at(picture, 0.5, 39.5 / 40.0),
        color_at(picture, 0.5, 0.5),
    );
    assert!(
        last[0] > 200 && above[0] < 50,
        "last row {last:?}, middle {above:?}"
    );
}

#[test]
fn keeps_greys_as_they_are() {
    // A frame of each grey, from black to white, encoded and decoded: a
    // conversion between colour spaces on the way shows as a curve.
    const LEVELS: [u8; 9] = [16, 32, 64, 96, 128, 160, 192, 224, 235];
    let path = temporary("greys.mp4");
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 64,
        height: 64,
        bitrate: 4_000_000,
        quality: None,
        fps: FPS,
    };
    let mut writer = Writer::new(&path, Container::Mp4, &video, None).unwrap();
    for level in LEVELS {
        add_drawn(&mut writer, (64, 64), |pixels, _| {
            for pixel in pixels.as_chunks_mut::<4>().0 {
                *pixel = [level, level, level, 255];
            }
        })
        .unwrap();
    }
    writer.finish().unwrap();
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let decoded: Vec<[u8; 3]> = (0..LEVELS.len())
        .map(|i| middle(reader.frame_at(i as f64 / 30.0).unwrap().unwrap().1))
        .collect();
    eprintln!("greys {LEVELS:?} came back as {decoded:?}");
    for (level, color) in LEVELS.into_iter().zip(decoded) {
        for channel in color {
            assert!(
                channel.abs_diff(level) <= 3,
                "{level} came back as {color:?}"
            );
        }
    }
}

#[test]
fn reads_b_frames_at_their_times() {
    // Ten frames from x264, each its own grey (luma 16, 40, … 232 in video's
    // range: 0, 28, … 252 as RGB), stored out of order (I B B P …) and
    // shifted back into place by the file's edit list, as most films are
    // (made by ffmpeg).
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/b-frames.mp4");
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let frames: Vec<(f64, u8)> = (0..10)
        .map(|i| {
            let (time, picture) = reader.frame_at(f64::from(i) / 30.0).unwrap().unwrap();
            (time, middle(picture)[1])
        })
        .collect();
    for (i, &(time, grey)) in frames.iter().enumerate() {
        let level = (24.0 * i as f64 * 255.0 / 219.0).round() as u8;
        assert!(
            (time - i as f64 / 30.0).abs() < 1e-3 && grey.abs_diff(level) <= 4,
            "frame {i} should be {level} at {:.3}: {frames:?}",
            i as f64 / 30.0
        );
    }
}

#[test]
fn reads_a_scene_effect_as_the_editor_sends_it() {
    let frame: compositor::FrameDescriptor = serde_json::from_value(serde_json::json!({
        "width": 64,
        "height": 64,
        "clear": { "color": [0, 0, 0, 1] },
        "items": [{
            "type": "sceneEffect",
            "effectPassGroups": [[{ "shader": "sharpen", "uniforms": { "u_amount": 1 } }]]
        }]
    }))
    .unwrap();
    let compositor::FrameItemDescriptor::SceneEffect {
        effect_pass_groups, ..
    } = &frame.items[0]
    else {
        panic!("not a scene effect");
    };
    assert_eq!(effect_pass_groups.len(), 1);
}

/// A layer showing the texture `id` over the whole of a `size` canvas.
fn frame_showing(id: &str, size: u32) -> compositor::FrameDescriptor {
    frame_sized(id, size, size)
}

/// A layer showing the texture `id` over the whole of a canvas this size.
fn frame_sized(id: &str, width: u32, height: u32) -> compositor::FrameDescriptor {
    let (center_x, center_y) = (width as f32 / 2.0, height as f32 / 2.0);
    serde_json::from_value(serde_json::json!({
        "width": width,
        "height": height,
        "clear": { "color": [0, 0, 0, 1] },
        "items": [{
            "type": "layer",
            "textureId": id,
            "transform": {
                "centerX": center_x, "centerY": center_y, "width": width, "height": height,
                "rotationDegrees": 0, "flipX": false, "flipY": false
            },
            "opacity": 1,
            "blendMode": "normal",
            "effectPassGroups": [],
            "mask": null
        }]
    }))
    .unwrap()
}

// What the export test makes: on a Mac, HEVC in QuickTime; elsewhere, which
// writes only MP4, H.264, which every system encodes (the Windows runners
// have no HEVC encoder).
#[cfg(target_os = "macos")]
const DRAWN: (&str, Container, VideoCodec) = ("drawn.mov", Container::Mov, VideoCodec::Hevc);
#[cfg(not(target_os = "macos"))]
const DRAWN: (&str, Container, VideoCodec) = ("drawn.mp4", Container::Mp4, VideoCodec::Avc);

#[test]
fn draws_a_source_into_a_film_cut_and_scaled() {
    let source = temporary("drawn-source.mp4");
    make_source(&source);
    let (name, container, codec) = DRAWN;
    let path = temporary(name);
    // A 128-pixel project, a quarter cut from the left, scaled to 48×64.
    let options = StartOptions {
        path: path.to_str().unwrap().to_owned(),
        format: container,
        width: 128,
        height: 128,
        crop: Crop {
            left: 32,
            ..Crop::default()
        },
        output_width: 48,
        output_height: 64,
        fps: FPS,
        video_codec: codec,
        video_bitrate: 1_000_000,
        priority: Default::default(),
        tags: Default::default(),
        video_quality: None,
        audio: Some(AudioSettings {
            channels: 2,
            sample_rate: 44_100,
            bitrate: 128_000,
        }),
        audio_copy: None,
        subtitles: Vec::new(),
    };
    let Ok(mut worker) = Worker::new(&path, &options) else {
        eprintln!("No GPU: skipped");
        return;
    };
    // The editor's drawing, under the video: never seen, but uploaded.
    let drawing = Message::Texture {
        id: "drawing".into(),
        width: 2,
        height: 2,
        pixels: vec![255; 16],
    };
    worker.handle(drawing).unwrap();
    // A second of a tone, sent ahead of the frames as the editor does.
    let tone: Vec<f32> = (0..44_100)
        .flat_map(|i| {
            let sample = (i as f32 * 440.0 * std::f32::consts::TAU / 44_100.0).sin() * 0.5;
            [sample, sample]
        })
        .collect();
    worker
        .handle(Message::Audio {
            samples: tone,
            is_last: true,
        })
        .unwrap();
    for i in 0..30 {
        let video = VideoFrame {
            texture_id: "video".into(),
            location: source.clone(),
            stream: String::new(),
            time: i as f64 / 30.0,
        };
        let message = Message::Frame {
            frame: frame_showing("video", 128),
            videos: vec![video],
            released: if i == 0 {
                vec!["drawing".into()]
            } else {
                vec![]
            },
        };
        worker.handle(message).unwrap();
    }
    worker.finish().unwrap();

    assert_eq!(
        decode::probe(&path).unwrap(),
        Some(SourceInfo {
            width: 48,
            height: 64,
            rotation: 0
        })
    );
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (_, pixels) = reader.frame_at(0.5).unwrap().unwrap();
    assert_grey(middle(pixels), grey(15));
    let (time, _) = reader.frame_at(5.0).unwrap().unwrap();
    assert!((time - 29.0 / 30.0).abs() < 1e-3, "{time}");
}

/// What a film says wrote it, for the whole film rather than one of its
/// tracks: MP4's encoding tool (©too), QuickTime's software (©swr).
fn written_by(path: &Path) -> Vec<String> {
    let file = std::fs::read(path).unwrap();
    let number = |at: usize, width: usize| {
        file[at..at + width]
            .iter()
            .fold(0usize, |value, &byte| (value << 8) | usize::from(byte))
    };
    let mut found = Vec::new();
    for at in 4..file.len().saturating_sub(8) {
        match &file[at..at + 4] {
            b"\xa9too" if file.get(at + 8..at + 12) == Some(b"data") && at + 20 <= file.len() => {
                let end = (at + 4 + number(at + 4, 4)).min(file.len());
                found.push(String::from_utf8_lossy(&file[at + 20..end]).into_owned());
            }
            b"\xa9swr" => {
                let end = (at + 8 + number(at + 4, 2)).min(file.len());
                found.push(String::from_utf8_lossy(&file[at + 8..end]).into_owned());
            }
            _ => {}
        }
    }
    found
}

/// A film's user data and metadata boxes, wherever they are, as bytes: what
/// a failure shows.
fn metadata_boxes(path: &Path) -> Vec<String> {
    let file = std::fs::read(path).unwrap();
    (4..file.len().saturating_sub(4))
        .filter(|&at| matches!(&file[at..at + 4], b"udta" | b"meta"))
        .map(|at| {
            let size = u32::from_be_bytes(file[at - 4..at].try_into().unwrap()) as usize;
            file[at - 4..(at - 4 + size).min(file.len())]
                .escape_ascii()
                .to_string()
        })
        .collect()
}

#[test]
fn says_what_wrote_the_film() {
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 64,
        height: 64,
        bitrate: 1_000_000,
        quality: None,
        fps: FPS,
    };
    // MP4 and, on a Mac, QuickTime.
    for container in super::encode::capabilities().formats {
        let path = temporary(&format!("written.{container:?}"));
        let mut writer = Writer::new(&path, container, &video, None).unwrap();
        for i in 0..10 {
            add_drawn(&mut writer, (64, 64), |pixels, _| {
                for pixel in pixels.as_chunks_mut::<4>().0 {
                    *pixel = [grey(i), grey(i), grey(i), 255];
                }
            })
            .unwrap();
        }
        writer.finish().unwrap();
        let found = written_by(&path);
        assert!(
            found
                .iter()
                .any(|name| name == super::settings::WRITING_APP),
            "{container:?}: {found:?} in {:?}",
            metadata_boxes(&path)
        );
        // On a Mac, an MP4's index first, so it plays as it downloads.
        if cfg!(target_os = "macos") && container == Container::Mp4 {
            let file = std::fs::read(&path).unwrap();
            let at = |kind: &[u8]| file.windows(4).position(|window| window == kind);
            assert!(at(b"moov") < at(b"mdat"), "the index after the data");
        }
    }
}

/// Whether a box of `kind` holds `text`.
fn has_box_with(file: &[u8], kind: &[u8; 4], text: &str) -> bool {
    (4..file.len().saturating_sub(4))
        .filter(|&at| &file[at..at + 4] == kind)
        .any(|at| {
            let size = u32::from_be_bytes(file[at - 4..at].try_into().unwrap()) as usize;
            file[at - 4..(at - 4 + size).min(file.len())]
                .windows(text.len())
                .any(|window| window == text.as_bytes())
        })
}

#[test]
fn writes_the_films_details() {
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 64,
        height: 64,
        bitrate: 1_000_000,
        quality: None,
        fps: FPS,
    };
    use super::settings::{FileTag, FileTags};
    let tags: FileTags = [
        (FileTag::Title, "  A walk by the river "),
        (FileTag::Artist, "Someone"),
        (FileTag::Date, "2026-11-13"),
        (FileTag::Genre, "Travel"),
        (FileTag::Description, "An afternoon's walk"),
        (FileTag::Comment, "First cut"),
        (FileTag::Location, "+48.8584+002.2945+035.000/"),
        (FileTag::Make, "Apple"),
        (FileTag::Model, "iPhone 17 Pro"),
    ]
    .into_iter()
    .collect();
    for container in super::encode::capabilities().formats {
        let path = temporary(&format!("details.{container:?}"));
        let mut writer =
            Writer::with_subtitles(&path, container, &video, None, &[], &tags).unwrap();
        for i in 0..5 {
            add_drawn(&mut writer, (64, 64), |pixels, _| {
                for pixel in pixels.as_chunks_mut::<4>().0 {
                    *pixel = [grey(i), grey(i), grey(i), 255];
                }
            })
            .unwrap();
        }
        writer.finish().unwrap();
        let file = std::fs::read(&path).unwrap();
        let boxes = metadata_boxes(&path);
        // Trimmed, as players show it; who wrote it, still.
        assert!(
            has_box_with(&file, b"\xa9nam", "A walk by the river")
                && !has_box_with(&file, b"\xa9nam", "  A walk"),
            "{container:?}: {boxes:?}"
        );
        assert!(
            written_by(&path)
                .iter()
                .any(|name| name == super::settings::WRITING_APP)
        );
        // The day as a date and time, which Apple's frameworks read as a
        // date; the place and the camera in QuickTime's user data, where
        // they, Android's and ffmpeg read them.
        for (kind, text) in [
            (b"\xa9ART", "Someone"),
            (b"\xa9day", "2026-11-13T12:00:00Z"),
            (b"\xa9cmt", "First cut"),
            (b"\xa9xyz", "+48.8584+002.2945+035.000/"),
            (b"\xa9mak", "Apple"),
            (b"\xa9mod", "iPhone 17 Pro"),
        ] {
            assert!(
                has_box_with(&file, kind, text),
                "{container:?} {text}: {boxes:?}"
            );
        }
        // An MP4's place and day where Apple's frameworks read them there.
        if container == Container::Mp4 {
            assert!(
                has_box_with(&file, b"date", "2026-11-13T12:00:00Z")
                    && has_box_with(&file, b"loci", "earth"),
                "{boxes:?}"
            );
        }
    }
}

#[test]
fn a_cancelled_export_leaves_no_file_and_the_one_it_was_to_replace() {
    let path = temporary("cancelled.mp4");
    std::fs::write(&path, b"a film the user has").unwrap();
    let partial = crate::export::partial_path(&path).unwrap();
    let options = StartOptions {
        path: path.to_str().unwrap().to_owned(),
        format: Container::Mp4,
        width: 64,
        height: 64,
        crop: Crop::default(),
        output_width: 64,
        output_height: 64,
        fps: FPS,
        video_codec: VideoCodec::Avc,
        video_bitrate: 1_000_000,
        priority: Default::default(),
        tags: Default::default(),
        video_quality: None,
        audio: None,
        audio_copy: None,
        subtitles: Vec::new(),
    };
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let (ready_sender, ready) = std::sync::mpsc::channel();
    let failure = std::sync::Mutex::new(None);
    let (worker_partial, worker_path) = (partial.clone(), path.clone());
    let (options, failure) = (&options, &failure);
    std::thread::scope(|scope| {
        scope.spawn(move || {
            super::run(
                &worker_partial,
                &worker_path,
                options,
                &receiver,
                &ready_sender,
                failure,
                &super::watch::Pulse::default(),
            );
        });
        if ready.recv().unwrap().is_err() {
            eprintln!("No GPU: skipped");
            return;
        }
        assert!(partial.exists());
        assert_eq!(std::fs::read(&path).unwrap(), b"a film the user has");
        drop(sender);
    });
    assert!(!partial.exists());
    assert_eq!(std::fs::read(&path).unwrap(), b"a film the user has");
}

#[cfg(target_os = "macos")]
#[test]
fn prores_goes_only_in_a_quicktime_file() {
    let video = VideoSettings {
        codec: VideoCodec::ProRes,
        width: 64,
        height: 64,
        bitrate: 0,
        quality: None,
        fps: FPS,
    };
    assert!(Writer::new(&temporary("prores.mp4"), Container::Mp4, &video, None).is_err());
    let path = temporary("prores.mov");
    let mut writer = Writer::new(&path, Container::Mov, &video, None).unwrap();
    let buffer = writer.pixel_buffer().unwrap();
    writer.add_frame(&buffer).unwrap();
    writer.finish().unwrap();
    assert!(decode::probe(&path).unwrap().is_some());
}

/// Frames hard enough to encode that the encoder interleaves them with the
/// sound by the second, as it does a film's.
fn add_noisy_frames(writer: &mut Writer, frames: std::ops::Range<usize>) -> Result<(), String> {
    for i in frames {
        add_drawn(writer, (320, 240), |pixels, _| {
            for (j, byte) in pixels.iter_mut().enumerate() {
                *byte = ((j * 7919 + i * 104_729) % 251) as u8;
            }
        })
        .map_err(|error| format!("frame {i}: {error}"))?;
    }
    Ok(())
}

fn writer_with_sound(name: &str) -> Writer {
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 320,
        height: 240,
        bitrate: 2_000_000,
        quality: None,
        fps: FPS,
    };
    let audio = AudioSettings {
        channels: 2,
        sample_rate: 44_100,
        bitrate: 128_000,
    };
    Writer::new(
        &temporary(name),
        Container::Mp4,
        &video,
        Some(Audio::Mix(audio)),
    )
    .unwrap()
}

#[test]
fn the_end_of_the_sound_lets_the_last_frames_through() {
    let mut writer = writer_with_sound("ending.mp4");
    writer.add_audio(&vec![0.1; 44_100 * 4 * 2], true).unwrap();
    add_noisy_frames(&mut writer, 0..120).unwrap();
    writer.finish().unwrap();
}

#[test]
fn sound_sent_ahead_keeps_the_frames_going_across_windows() {
    // As the editor sends it (AUDIO_LEAD in native-exporter.ts): 12 s in
    // windows of 10, each once the frames are within 3 s of the sound's end.
    // Sent no sooner, the frames stop short of each window's end.
    let lead = 3.0;
    let mut writer = writer_with_sound("windows.mp4");
    let mut sent = 0.0;
    for i in 0..360 {
        let time = f64::from(i) / 30.0;
        while sent < 12.0 && sent <= time + lead {
            let length = (12.0f64 - sent).min(10.0);
            let samples = vec![0.1; (44_100.0 * length) as usize * 2];
            writer.add_audio(&samples, sent + length >= 12.0).unwrap();
            sent += length;
        }
        add_noisy_frames(&mut writer, i as usize..i as usize + 1).unwrap();
    }
    writer.finish().unwrap();
}

/// A file's sound as it's stored, up to `end` seconds: its packets' sizes,
/// and how long they last.
#[cfg(target_os = "macos")]
fn stored_sound(path: &Path, end: f64) -> (Vec<usize>, f64) {
    use objc2_av_foundation::{AVAssetReader, AVAssetReaderTrackOutput, AVMediaTypeAudio};
    use objc2_core_media::{CMTimeRange, kCMTimeZero};

    let asset = decode::open_asset(path).unwrap();
    #[allow(deprecated)]
    let track = unsafe { asset.tracksWithMediaType(AVMediaTypeAudio.unwrap()) }
        .firstObject()
        .expect("no sound");
    let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(&asset) }.unwrap();
    let output = unsafe {
        AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&track, None)
    };
    unsafe {
        reader.addOutput(&output);
        reader.setTimeRange(CMTimeRange {
            start: kCMTimeZero,
            duration: super::av::seconds(end),
        });
        assert!(reader.startReading());
    }
    let (mut sizes, mut last) = (Vec::new(), 0.0);
    while let Some(sample) = unsafe { output.copyNextSampleBuffer() } {
        let count = unsafe { sample.num_samples() } as usize;
        sizes.extend((0..count).map(|i| unsafe { sample.sample_size(i as _) }));
        let start = super::av::to_seconds(unsafe { sample.presentation_time_stamp() });
        last = start + super::av::to_seconds(unsafe { sample.duration() });
    }
    (sizes, last)
}

/// A file's sound as it's stored, up to `end` seconds: its packets' sizes,
/// and how long they last, as GStreamer's demuxer reads them.
#[cfg(target_os = "linux")]
fn stored_sound(path: &Path, end: f64) -> (Vec<usize>, f64) {
    use gstreamer as gst;
    use gstreamer::prelude::*;

    let pipeline = super::pipeline::launch(
        "filesrc name=file ! qtdemux name=demux demux.audio_0 ! appsink name=sound sync=false",
    )
    .unwrap();
    pipeline
        .by_name("file")
        .unwrap()
        .set_property("location", path.to_str().unwrap());
    let sound: gstreamer_app::AppSink = super::pipeline::by_name(&pipeline, "sound").unwrap();
    pipeline.set_state(gst::State::Playing).unwrap();
    let (mut sizes, mut last) = (Vec::new(), 0.0);
    while let Some(sample) = sound.try_pull_sample(gst::ClockTime::from_seconds(10)) {
        let buffer = sample.buffer().unwrap();
        let start = super::pipeline::seconds(buffer.pts().unwrap());
        if start >= end {
            break;
        }
        sizes.push(buffer.size());
        last = start + buffer.duration().map_or(0.0, super::pipeline::seconds);
    }
    pipeline.set_state(gst::State::Null).unwrap();
    (sizes, last)
}

/// A file's sound as it's stored, up to `end` seconds: its packets' sizes,
/// and how long they last, as Media Foundation's source reader reads them.
#[cfg(windows)]
fn stored_sound(path: &Path, end: f64) -> (Vec<usize>, f64) {
    use super::media_foundation::{TICKS_PER_SECOND, start, wide};
    use windows::Win32::Media::MediaFoundation::{
        IMFSample, MF_SOURCE_READER_ALL_STREAMS, MF_SOURCE_READER_FIRST_AUDIO_STREAM,
        MF_SOURCE_READERF_ENDOFSTREAM, MFCreateSourceReaderFromURL,
    };
    use windows::core::PCWSTR;

    start().unwrap();
    let url = wide(path).unwrap();
    let reader = unsafe { MFCreateSourceReaderFromURL(PCWSTR(url.as_ptr()), None) }.unwrap();
    let sound = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
    unsafe {
        reader
            .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .unwrap();
        reader.SetStreamSelection(sound, true).unwrap();
        let stored = reader.GetNativeMediaType(sound, 0).unwrap();
        reader.SetCurrentMediaType(sound, None, &stored).unwrap();
    }
    let ticks = TICKS_PER_SECOND as f64;
    let (mut sizes, mut last) = (Vec::new(), 0.0);
    loop {
        let mut flags = 0u32;
        let mut time = 0i64;
        let mut sample: Option<IMFSample> = None;
        unsafe {
            reader.ReadSample(
                sound,
                0,
                None,
                Some(&mut flags),
                Some(&mut time),
                Some(&mut sample),
            )
        }
        .unwrap();
        if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 || time as f64 / ticks >= end {
            break;
        }
        let Some(sample) = sample else {
            continue;
        };
        sizes.push(unsafe { sample.GetTotalLength() }.unwrap() as usize);
        let duration = unsafe { sample.GetSampleDuration() }.unwrap_or(0);
        last = (time + duration) as f64 / ticks;
    }
    (sizes, last)
}

#[test]
fn copies_a_files_sound_as_it_is() {
    // Two seconds of film and sound, the first second exported with its sound copied.
    let source = temporary("with-sound.mp4");
    let mut writer = Writer::new(
        &source,
        Container::Mp4,
        &VideoSettings {
            codec: VideoCodec::Avc,
            width: 64,
            height: 64,
            bitrate: 1_000_000,
            quality: None,
            fps: FPS,
        },
        Some(Audio::Mix(AudioSettings {
            channels: 2,
            sample_rate: 44_100,
            bitrate: 128_000,
        })),
    )
    .unwrap();
    let tone: Vec<f32> = (0..44_100 * 2)
        .flat_map(|i| {
            let sample = (i as f32 * 440.0 * std::f32::consts::TAU / 44_100.0).sin() * 0.5;
            [sample, sample]
        })
        .collect();
    writer.add_audio(&tone, true).unwrap();
    for i in 0..60 {
        add_drawn(&mut writer, (64, 64), |pixels, _| pixels.fill(grey(i % 30))).unwrap();
    }
    writer.finish().unwrap();

    let path = temporary("copied.mp4");
    let options = StartOptions {
        path: path.to_str().unwrap().to_owned(),
        format: Container::Mp4,
        width: 64,
        height: 64,
        crop: Crop::default(),
        output_width: 64,
        output_height: 64,
        fps: FPS,
        video_codec: DRAWN.2,
        video_bitrate: 1_000_000,
        priority: Default::default(),
        tags: Default::default(),
        video_quality: None,
        audio: None,
        audio_copy: Some(super::AudioCopy {
            path: source.clone(),
            end: 1.0,
        }),
        subtitles: Vec::new(),
    };
    let Ok(mut worker) = Worker::new(&path, &options) else {
        eprintln!("No GPU: skipped");
        return;
    };
    for i in 0..30 {
        let video = VideoFrame {
            texture_id: "video".into(),
            location: source.clone(),
            stream: String::new(),
            time: f64::from(i) / 30.0,
        };
        let message = Message::Frame {
            frame: frame_showing("video", 64),
            videos: vec![video],
            released: vec![],
        };
        worker.handle(message).unwrap();
    }
    worker.finish().unwrap();

    let (copied, copied_end) = stored_sound(&path, f64::INFINITY);
    let (original, _) = stored_sound(&source, 1.0);
    assert_eq!(copied, original, "the packets aren't the source's");
    assert!((copied_end - 1.0).abs() < 0.05, "{copied_end}");
}

#[test]
fn constant_quality_steers_the_encoder() {
    if !super::encode::constant_quality() {
        eprintln!("No constant quality here: skipped");
        return;
    }
    let size_at = |codec: VideoCodec, quality: f32| {
        let path = temporary(&format!("quality-{codec:?}-{quality}.mp4"));
        let video = VideoSettings {
            codec,
            width: 320,
            height: 240,
            bitrate: 0,
            quality: Some(quality),
            fps: FPS,
        };
        let mut writer = Writer::new(&path, Container::Mp4, &video, None).unwrap();
        add_noisy_frames(&mut writer, 0..60).unwrap();
        writer.finish().unwrap();
        std::fs::metadata(&path).unwrap().len()
    };
    let made = super::encode::capabilities().video_codecs;
    for codec in [VideoCodec::Avc, VideoCodec::Hevc] {
        if !made.contains(&codec) {
            continue;
        }
        let (low, high) = (size_at(codec, 0.2), size_at(codec, 0.9));
        assert!(
            high > low * 2,
            "{codec:?}: {low} bytes at 0.2, {high} at 0.9"
        );
    }
}

/// A second of 64x32 frames, bright above and dark below, stored as a phone
/// stores one held upright: on its side, to be turned a quarter clockwise
/// (made by ffmpeg, with `-display_rotation -90`).
fn turned_source() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/turned.mp4")
}

#[test]
fn turns_a_source_as_it_is_shown() {
    let turned = turned_source();
    assert_eq!(
        decode::probe(&turned).unwrap(),
        Some(SourceInfo {
            width: 32,
            height: 64,
            rotation: 90
        })
    );

    let path = temporary("upright.mp4");
    let options = StartOptions {
        path: path.to_str().unwrap().to_owned(),
        format: Container::Mp4,
        width: 32,
        height: 64,
        crop: Crop::default(),
        output_width: 32,
        output_height: 64,
        fps: FPS,
        video_codec: VideoCodec::Avc,
        video_bitrate: 1_000_000,
        priority: Default::default(),
        tags: Default::default(),
        video_quality: None,
        audio: None,
        audio_copy: None,
        subtitles: Vec::new(),
    };
    let Ok(mut worker) = Worker::new(&path, &options) else {
        eprintln!("No GPU: skipped");
        return;
    };
    for i in 0..30 {
        let video = VideoFrame {
            texture_id: "video".into(),
            location: turned.clone(),
            stream: String::new(),
            time: f64::from(i) / 30.0,
        };
        let message = Message::Frame {
            frame: frame_sized("video", 32, 64),
            videos: vec![video],
            released: vec![],
        };
        worker.handle(message).unwrap();
    }
    worker.finish().unwrap();

    // Turned clockwise, what was above is on the right.
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (_, pixels) = reader.frame_at(0.5).unwrap().unwrap();
    let (left, right) = (
        color_at(pixels, 0.25, 0.5)[0],
        color_at(pixels, 0.75, 0.5)[0],
    );
    assert!(right > 200 && left < 50, "left {left}, right {right}");
}

/// How fast the native export goes without the editor: decoding alone, then
/// whole exports, from a 4K film. `cargo test --release -p magnetcut
/// native_speed -- --ignored --nocapture`.
#[test]
#[ignore]
fn native_speed() {
    use std::time::Instant;

    const FRAMES: usize = 120;
    let source = temporary("speed-source.mp4");
    let video = VideoSettings {
        codec: VideoCodec::Avc,
        width: 3840,
        height: 2160,
        bitrate: 40_000_000,
        quality: None,
        fps: FPS,
    };
    let mut writer = Writer::new(&source, Container::Mp4, &video, None).unwrap();
    for i in 0..FRAMES {
        add_drawn(&mut writer, (3840, 2160), |pixels, row| {
            for (y, line) in pixels.chunks_exact_mut(row).enumerate() {
                let level = ((y + i * 8) % 256) as u8;
                for pixel in line.as_chunks_mut::<4>().0 {
                    *pixel = [level, 255 - level, level / 2, 255];
                }
            }
        })
        .unwrap();
    }
    writer.finish().unwrap();

    let started = Instant::now();
    let mut reader = VideoReader::open(&source, 0.0).unwrap();
    for i in 0..FRAMES {
        reader.frame_at(i as f64 / 30.0).unwrap().unwrap();
    }
    let decoding = started.elapsed().as_secs_f64();
    eprintln!(
        "decoding 4K: {:.0} frames a second",
        FRAMES as f64 / decoding
    );

    let made = super::encode::capabilities().video_codecs;
    for (name, codec, size) in [
        ("4K HEVC", VideoCodec::Hevc, (3840, 2160)),
        ("4K to 1080p H.264", VideoCodec::Avc, (1920, 1080)),
        ("4K to 1080p AV1", VideoCodec::Av1, (1920, 1080)),
    ] {
        if !made.contains(&codec) {
            continue;
        }
        let path = temporary("speed.mp4");
        let options = StartOptions {
            path: path.to_str().unwrap().to_owned(),
            format: Container::Mp4,
            width: 3840,
            height: 2160,
            crop: Crop::default(),
            output_width: size.0,
            output_height: size.1,
            fps: FPS,
            video_codec: codec,
            video_bitrate: 20_000_000,
            priority: Default::default(),
            tags: Default::default(),
            video_quality: None,
            audio: None,
            audio_copy: None,
            subtitles: Vec::new(),
        };
        let started = Instant::now();
        let mut worker = Worker::new(&path, &options).unwrap();
        for i in 0..FRAMES {
            let video = VideoFrame {
                texture_id: "video".into(),
                location: source.clone(),
                stream: String::new(),
                time: i as f64 / 30.0,
            };
            let message = Message::Frame {
                frame: frame_sized("video", 3840, 2160),
                videos: vec![video],
                released: vec![],
            };
            worker.handle(message).unwrap();
        }
        worker.finish().unwrap();
        let seconds = started.elapsed().as_secs_f64();
        eprintln!("{name}: {:.0} frames a second", FRAMES as f64 / seconds);
    }
}

/// PQ's code value for a light level in nits (SMPTE ST 2084).
#[cfg(target_os = "macos")]
fn pq(nits: f64) -> f64 {
    let (m1, m2) = (0.159_301_757_812_5, 78.843_75);
    let (c1, c2, c3) = (0.835_937_5, 18.851_562_5, 18.687_5);
    let level = (nits / 10_000.0).powf(m1);
    ((c1 + c2 * level) / (1.0 + c3 * level)).powf(m2)
}

/// A second of HDR10 (HEVC Main10, BT.2020, PQ), 64x32: four bands of grey,
/// at 100, 203, 400 and 1000 nits from the left.
#[cfg(target_os = "macos")]
fn make_hdr_source(path: &Path) -> Result<(), String> {
    use super::av::{any, av, dictionary, file_url, fraction};
    use objc2_av_foundation::{
        AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor,
        AVFileTypeQuickTimeMovie, AVMediaTypeVideo, AVVideoCodecKey, AVVideoCodecTypeHEVC,
        AVVideoColorPrimaries_ITU_R_2020, AVVideoColorPrimariesKey, AVVideoColorPropertiesKey,
        AVVideoCompressionPropertiesKey, AVVideoHeightKey, AVVideoProfileLevelKey,
        AVVideoTransferFunction_SMPTE_ST_2084_PQ, AVVideoTransferFunctionKey, AVVideoWidthKey,
        AVVideoYCbCrMatrix_ITU_R_2020, AVVideoYCbCrMatrixKey,
    };
    use objc2_core_video::{
        CVPixelBufferGetBaseAddressOfPlane, CVPixelBufferGetBytesPerRowOfPlane, CVPixelBufferPool,
        kCVPixelBufferHeightKey, kCVPixelBufferIOSurfacePropertiesKey,
        kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey,
        kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
    };
    use objc2_foundation::{NSDictionary, NSNumber, NSString};

    let _ = std::fs::remove_file(path);
    let url = file_url(path)?;
    let writer = unsafe {
        AVAssetWriter::assetWriterWithURL_fileType_error(&url, av!(AVFileTypeQuickTimeMovie))
    }
    .map_err(|error| error.to_string())?;
    let colors = dictionary(&[
        (
            av!(AVVideoColorPrimariesKey),
            any(av!(AVVideoColorPrimaries_ITU_R_2020)),
        ),
        (
            av!(AVVideoTransferFunctionKey),
            any(av!(AVVideoTransferFunction_SMPTE_ST_2084_PQ)),
        ),
        (
            av!(AVVideoYCbCrMatrixKey),
            any(av!(AVVideoYCbCrMatrix_ITU_R_2020)),
        ),
    ]);
    let main10 = NSString::from_str("HEVC_Main10_AutoLevel");
    let compression = dictionary(&[(av!(AVVideoProfileLevelKey), any(&main10))]);
    let (width, height) = (NSNumber::new_u32(64), NSNumber::new_u32(32));
    let settings = dictionary(&[
        (av!(AVVideoCodecKey), any(av!(AVVideoCodecTypeHEVC))),
        (av!(AVVideoWidthKey), any(&width)),
        (av!(AVVideoHeightKey), any(&height)),
        (av!(AVVideoColorPropertiesKey), any(&colors)),
        (av!(AVVideoCompressionPropertiesKey), any(&compression)),
    ]);
    let input = unsafe {
        AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(
            av!(AVMediaTypeVideo),
            Some(&settings),
        )
    };
    let format = NSNumber::new_u32(kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange);
    let surface = NSDictionary::<NSString>::new();
    let attributes = unsafe {
        dictionary(&[
            (
                super::av::bridged(kCVPixelBufferPixelFormatTypeKey),
                any(&format),
            ),
            (super::av::bridged(kCVPixelBufferWidthKey), any(&width)),
            (super::av::bridged(kCVPixelBufferHeightKey), any(&height)),
            (
                super::av::bridged(kCVPixelBufferIOSurfacePropertiesKey),
                any(&surface),
            ),
        ])
    };
    let adaptor = unsafe {
        AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(&input, Some(&attributes))
    };
    unsafe {
        writer.addInput(&input);
        assert!(writer.startWriting(), "{:?}", writer.error());
        writer.startSessionAtSourceTime(objc2_core_media::kCMTimeZero);
    }
    let luma = |nits: f64| ((64.0 + 876.0 * pq(nits)).round() as u16) << 6;
    for i in 0..30 {
        while !unsafe { input.isReadyForMoreMediaData() } {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        let pool: objc2::rc::Retained<CVPixelBufferPool> =
            unsafe { adaptor.pixelBufferPool() }.ok_or("no pool")?;
        let mut raw = std::ptr::null_mut();
        unsafe {
            CVPixelBufferPool::create_pixel_buffer(None, &pool, std::ptr::NonNull::from(&mut raw))
        };
        let buffer = unsafe {
            objc2_core_foundation::CFRetained::from_raw(
                std::ptr::NonNull::new(raw).ok_or("no buffer")?,
            )
        };
        let lock = objc2_core_video::CVPixelBufferLockFlags(0);
        unsafe { objc2_core_video::CVPixelBufferLockBaseAddress(&buffer, lock) };
        for plane in 0..2 {
            let row = CVPixelBufferGetBytesPerRowOfPlane(&buffer, plane);
            let rows = if plane == 0 { 32 } else { 16 };
            let base = CVPixelBufferGetBaseAddressOfPlane(&buffer, plane).cast::<u16>();
            for y in 0..rows {
                let line = unsafe { std::slice::from_raw_parts_mut(base.byte_add(y * row), 64) };
                for (x, sample) in line.iter_mut().enumerate() {
                    *sample = if plane == 0 {
                        luma([100.0, 203.0, 400.0, 1000.0][x / 16])
                    } else {
                        512 << 6
                    };
                }
            }
        }
        unsafe { objc2_core_video::CVPixelBufferUnlockBaseAddress(&buffer, lock) };
        assert!(unsafe {
            adaptor.appendPixelBuffer_withPresentationTime(&buffer, fraction(i, 30))
        });
    }
    unsafe { input.markAsFinished() };
    let (sender, receiver) = std::sync::mpsc::channel();
    let done = block2::RcBlock::new(move || {
        let _ = sender.send(());
    });
    unsafe { writer.finishWritingWithCompletionHandler(&done) };
    receiver.recv().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn tone_maps_an_hdr_source() {
    let path = temporary("hdr.mov");
    make_hdr_source(&path).unwrap();
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (_, pixels) = reader.frame_at(0.5).unwrap().unwrap();
    let levels = [8.0, 24.0, 40.0, 56.0].map(|x| color_at(pixels, x / 64.0, 0.5)[0]);
    // Brighter each band, as SDR: not PQ's own values (130 for 100 nits), and
    // rolled off rather than clipped at HDR's reference white (203 nits).
    let [hundred, reference, four_hundred, thousand] = levels;
    assert!(levels.is_sorted() && hundred < reference, "{levels:?}");
    assert!((160..=215).contains(&hundred), "{levels:?}");
    assert!(
        reference < 245 && four_hundred < 255 && thousand >= 245,
        "{levels:?}"
    );
}

/// A film's frames as stored: how many, and which are marked as not ones to
/// start decoding from.
#[cfg(target_os = "macos")]
fn stored_frames(path: &Path) -> (usize, Vec<bool>) {
    use objc2_av_foundation::{AVAssetReader, AVAssetReaderTrackOutput, AVMediaTypeVideo};
    use objc2_core_foundation::{CFBoolean, CFDictionary};
    use objc2_core_media::kCMSampleAttachmentKey_NotSync;

    let asset = decode::open_asset(path).unwrap();
    #[allow(deprecated)]
    let track = unsafe { asset.tracksWithMediaType(AVMediaTypeVideo.unwrap()) }
        .firstObject()
        .unwrap();
    let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(&asset) }.unwrap();
    let output = unsafe {
        AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&track, None)
    };
    unsafe {
        reader.addOutput(&output);
        assert!(reader.startReading());
    }
    let mut not_sync = Vec::new();
    while let Some(sample) = unsafe { output.copyNextSampleBuffer() } {
        if unsafe { sample.num_samples() } == 0 {
            continue;
        }
        let marked = unsafe { sample.sample_attachments_array(false) }.is_some_and(|array| {
            let first = unsafe { array.value_at_index(0) }.cast::<CFDictionary>();
            let value = unsafe {
                (*first).value(
                    (kCMSampleAttachmentKey_NotSync as *const objc2_core_foundation::CFString)
                        .cast(),
                )
            };
            !value.is_null() && unsafe { (*value.cast::<CFBoolean>()).as_bool() }
        });
        not_sync.push(marked);
    }
    (not_sync.len(), not_sync)
}

#[cfg(target_os = "macos")]
#[test]
fn encodes_av1_with_rav1e() {
    let source = temporary("av1-source.mp4");
    let mut writer = Writer::new(
        &source,
        Container::Mp4,
        &VideoSettings {
            codec: VideoCodec::Avc,
            width: 64,
            height: 64,
            bitrate: 2_000_000,
            quality: None,
            fps: FPS,
        },
        None,
    )
    .unwrap();
    for i in 0..60 {
        add_drawn(&mut writer, (64, 64), |pixels, _| pixels.fill(grey(i % 30))).unwrap();
    }
    writer.finish().unwrap();

    let path = temporary("rav1e.mp4");
    let options = StartOptions {
        path: path.to_str().unwrap().to_owned(),
        format: Container::Mp4,
        width: 64,
        height: 64,
        crop: Crop::default(),
        output_width: 64,
        output_height: 64,
        fps: FPS,
        video_codec: VideoCodec::Av1,
        video_bitrate: 500_000,
        priority: Default::default(),
        tags: Default::default(),
        video_quality: None,
        audio: Some(AudioSettings {
            channels: 2,
            sample_rate: 44_100,
            bitrate: 128_000,
        }),
        audio_copy: None,
        subtitles: Vec::new(),
    };
    let Ok(mut worker) = Worker::new(&path, &options) else {
        eprintln!("No GPU: skipped");
        return;
    };
    worker
        .handle(Message::Audio {
            samples: vec![0.1; 44_100 * 2 * 2],
            is_last: true,
        })
        .unwrap();
    for i in 0..60 {
        let video = VideoFrame {
            texture_id: "video".into(),
            location: source.clone(),
            stream: String::new(),
            time: f64::from(i) / 30.0,
        };
        let message = Message::Frame {
            frame: frame_showing("video", 64),
            videos: vec![video],
            released: vec![],
        };
        worker.handle(message).unwrap();
    }
    worker.finish().unwrap();

    let (frames, not_sync) = stored_frames(&path);
    assert_eq!(frames, 60);
    assert!(
        !not_sync[0] && not_sync.iter().any(|&marked| marked),
        "{not_sync:?}"
    );
    // Only Macs with an AV1 decoder (M3 on) can show it.
    let decoded = VideoReader::open(&path, 0.0).and_then(|mut reader| {
        reader
            .frame_at(1.0)
            .map(|frame| frame.map(|(time, pixels)| (time, middle(pixels))))
    });
    match decoded {
        Ok(Some((time, color))) => {
            assert!((time - 1.0).abs() < 1e-3, "{time}");
            // Frame 30 shows the source's first grey again.
            assert_grey(color, grey(0));
        }
        Ok(None) => panic!("no frames decoded"),
        Err(error) => eprintln!("This Mac can't decode AV1 ({error}): the picture isn't checked"),
    }
}

/// A film's subtitle track as stored: each sample's start, end and text.
#[cfg(target_os = "macos")]
fn stored_subtitles(path: &Path) -> Vec<(f64, f64, String)> {
    use objc2_av_foundation::{AVAssetReader, AVAssetReaderTrackOutput, AVMediaTypeSubtitle};
    use std::ptr::NonNull;

    let asset = decode::open_asset(path).unwrap();
    #[allow(deprecated)]
    let track = unsafe { asset.tracksWithMediaType(AVMediaTypeSubtitle.unwrap()) }
        .firstObject()
        .expect("no subtitle track");
    let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(&asset) }.unwrap();
    let output = unsafe {
        AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&track, None)
    };
    unsafe {
        reader.addOutput(&output);
        assert!(reader.startReading());
    }
    let mut samples = Vec::new();
    while let Some(sample) = unsafe { output.copyNextSampleBuffer() } {
        let Some(block) = (unsafe { sample.data_buffer() }) else {
            continue;
        };
        let length = unsafe { block.data_length() };
        let mut data = vec![0u8; length];
        unsafe {
            objc2_core_media::CMBlockBuffer::copy_data_bytes(
                &block,
                0,
                length,
                NonNull::from(&mut data[..]).cast(),
            )
        };
        let text_length = usize::from(u16::from_be_bytes([data[0], data[1]]));
        let text = String::from_utf8(data[2..2 + text_length].to_vec()).unwrap();
        let start = super::av::to_seconds(unsafe { sample.presentation_time_stamp() });
        let end = start + super::av::to_seconds(unsafe { sample.duration() });
        samples.push((start, end, text));
    }
    samples
}

/// A film's subtitle track as stored: each sample's start, end and text, as
/// GStreamer's demuxer reads timed text.
#[cfg(target_os = "linux")]
fn stored_subtitles(path: &Path) -> Vec<(f64, f64, String)> {
    use gstreamer as gst;
    use gstreamer::prelude::*;

    let pipeline = super::pipeline::launch(
        "filesrc name=file ! qtdemux name=demux demux.subtitle_0 ! appsink name=text sync=false",
    )
    .unwrap();
    pipeline
        .by_name("file")
        .unwrap()
        .set_property("location", path.to_str().unwrap());
    let text: gstreamer_app::AppSink = super::pipeline::by_name(&pipeline, "text").unwrap();
    pipeline.set_state(gst::State::Playing).unwrap();
    let mut samples = Vec::new();
    while let Some(sample) = text.try_pull_sample(gst::ClockTime::from_seconds(10)) {
        let buffer = sample.buffer().unwrap();
        let start = super::pipeline::seconds(buffer.pts().unwrap());
        let end = start + buffer.duration().map_or(0.0, super::pipeline::seconds);
        let data = buffer.map_readable().unwrap();
        samples.push((start, end, String::from_utf8_lossy(&data).into_owned()));
    }
    pipeline.set_state(gst::State::Null).unwrap();
    samples
}

/// A film's subtitle track as stored, as `mp4_index.rs`, which added it
/// after Media Foundation, reads it back.
#[cfg(windows)]
fn stored_subtitles(path: &Path) -> Vec<(f64, f64, String)> {
    super::mp4_index::read_tracks(path).remove(0)
}

#[cfg(target_os = "macos")]
#[test]
fn adds_timed_text_that_avfoundation_reads() {
    // A finished film, as Media Foundation leaves one, its index at the end;
    // the tracks `mp4_index.rs` adds read back by AVFoundation, and the
    // picture still there.
    let path = temporary("timed-text.mp4");
    make_source(&path);
    let line = |start, end, text: &str| super::settings::SubtitleCue {
        start,
        end,
        text: text.into(),
    };
    let tracks = [
        super::settings::SubtitleTrack {
            cues: vec![line(0.2, 0.5, "Hello"), line(0.7, 0.9, "Café\nau lait")],
        },
        super::settings::SubtitleTrack {
            cues: vec![line(0.1, 0.4, "Bonjour")],
        },
    ];
    super::mp4_index::finish(&path, &tracks, (64, 64), &Default::default()).unwrap();
    let samples = stored_subtitles(&path);
    let lines: Vec<&str> = samples
        .iter()
        .map(|(_, _, text)| text.as_str())
        .filter(|text| !text.is_empty())
        .collect();
    assert_eq!(lines, ["Hello", "Café\nau lait"], "{samples:?}");
    let (start, end, _) = samples.iter().find(|(_, _, text)| text == "Hello").unwrap();
    assert!(
        (start - 0.2).abs() < 1e-3 && (end - 0.5).abs() < 1e-3,
        "{samples:?}"
    );
    let ours = super::mp4_index::read_tracks(&path);
    assert_eq!(ours.len(), 2);
    let mut reader = VideoReader::open(&path, 0.0).unwrap();
    let (_, picture) = reader.frame_at(0.5).unwrap().unwrap();
    assert_grey(middle(picture), grey(15));
}

#[test]
fn writes_subtitle_tracks_as_timed_text() {
    let source = temporary("subtitled-source.mp4");
    make_source(&source);
    // MP4 and, on a Mac, QuickTime.
    for container in super::encode::capabilities().formats {
        let name = format!("subtitled.{container:?}");
        let path = temporary(&name);
        let options = StartOptions {
            path: path.to_str().unwrap().to_owned(),
            format: container,
            width: 64,
            height: 64,
            crop: Crop::default(),
            output_width: 64,
            output_height: 64,
            fps: FPS,
            video_codec: VideoCodec::Avc,
            video_bitrate: 1_000_000,
            priority: Default::default(),
            tags: Default::default(),
            video_quality: None,
            audio: None,
            audio_copy: None,
            subtitles: vec![super::settings::SubtitleTrack {
                cues: vec![
                    super::settings::SubtitleCue {
                        start: 0.2,
                        end: 0.5,
                        text: "Hello".into(),
                    },
                    super::settings::SubtitleCue {
                        start: 0.7,
                        end: 0.9,
                        text: "Café\nau lait".into(),
                    },
                ],
            }],
        };
        let Ok(mut worker) = Worker::new(&path, &options) else {
            eprintln!("No GPU: skipped");
            return;
        };
        for i in 0..30 {
            let video = VideoFrame {
                texture_id: "video".into(),
                location: source.clone(),
                stream: String::new(),
                time: f64::from(i) / 30.0,
            };
            let message = Message::Frame {
                frame: frame_showing("video", 64),
                videos: vec![video],
                released: vec![],
            };
            worker.handle(message).unwrap();
        }
        worker.finish().unwrap();

        // The lines, at their times; the empty samples between them clear
        // the screen, where the demuxer passes them on.
        let samples = stored_subtitles(&path);
        let near = |a: f64, b: f64| (a - b).abs() < 1e-3;
        let lines: Vec<&(f64, f64, String)> = samples
            .iter()
            .filter(|(_, _, text)| !text.is_empty())
            .collect();
        let texts: Vec<&str> = lines.iter().map(|(_, _, text)| text.as_str()).collect();
        assert_eq!(texts, ["Hello", "Café\nau lait"], "{name}: {samples:?}");
        let (start, end, _) = lines[0];
        assert!(near(*start, 0.2) && near(*end, 0.5), "{name}: {samples:?}");
        let (start, end, _) = lines[1];
        assert!(near(*start, 0.7) && near(*end, 0.9), "{name}: {samples:?}");
        // And it's still a film this computer plays.
        let mut reader = VideoReader::open(&path, 0.0).unwrap();
        let (_, picture) = reader.frame_at(0.5).unwrap().unwrap();
        assert_grey(middle(picture), grey(15));
    }
}

/// What's encoded in hardware, as VideoToolbox says: on Apple silicon H.264
/// and HEVC are the media engine's; AV1 never is, being rav1e's.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
fn knows_what_the_hardware_encodes() {
    let made = super::encode::capabilities().hardware_codecs;
    assert!(made.contains(&VideoCodec::Avc), "{made:?}");
    assert!(made.contains(&VideoCodec::Hevc), "{made:?}");
    assert!(!made.contains(&VideoCodec::Av1), "{made:?}");
}
