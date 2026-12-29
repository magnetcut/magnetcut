// A source's pictures on Linux, decoded by GStreamer (in hardware where
// there's a VA-API decoder for the codec) and turned into BGRA, in the order
// the export asks for them: as `decode.rs` does with AVFoundation on macOS.

use std::path::Path;

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app::AppSink;
use gstreamer_video::{VideoFrameExt, VideoFrameRef, VideoInfo};

use super::frame_reader::{Frame, FrameReader, FrameSource};
use super::frames::{Picture, Pixels};
use super::pipeline::{by_name, clock_time, failure, launch, seconds, set_state};
use super::settings::SourceInfo;
use super::turn::Turner;

// FFmpeg's decoders in GStreamer (gst-libav 1.24, Ubuntu 24.04's) crash when
// a flush meets the end of a file: there they hand over the frames they held
// back, and one with nowhere to go, as the pipeline flushes for a seek or to
// stop, is dropped through the input frame there isn't (`no_output` in
// gstavviddec.c). So within this long of its end, a source is read to its
// end before it's flushed: the frames held back are well within it.
const END_MARGIN: f64 = 3.0;

// The file's first pictures, decoded by whatever the system has for them,
// as BGRA; a few decoded ahead, no more.
const DESCRIPTION: &str = "filesrc name=source ! decodebin ! videoconvert ! \
    appsink name=frames sync=false max-buffers=4 caps=video/x-raw,format=BGRA";

/// What a source is, if GStreamer can decode its pictures.
pub fn probe(location: &Path) -> Result<Option<SourceInfo>, String> {
    // A file it can't open or decode is one the web view's export may manage.
    let Ok(source) = Source::open(location) else {
        return Ok(None);
    };
    let (width, height) = Turner::shown_size(source.size, source.rotation);
    Ok(Some(SourceInfo {
        width,
        height,
        rotation: source.rotation,
    }))
}

/// A source opened for its pictures.
struct Source {
    pipeline: gst::Pipeline,
    frames: AppSink,
    size: (u32, u32),
    rotation: u32,
    /// In seconds.
    duration: f64,
    /// When the last frame read shows: none till one's read.
    last: Option<f64>,
}

impl Source {
    fn open(location: &Path) -> Result<Self, String> {
        let pipeline = launch(DESCRIPTION)?;
        let file = pipeline.by_name("source").ok_or("no source")?;
        file.set_property("location", location.to_str().ok_or("not a UTF-8 path")?);
        let frames: AppSink = by_name(&pipeline, "frames")?;
        // Stopped when dropped, should it go no further.
        let mut source = Self {
            pipeline,
            frames,
            size: (0, 0),
            rotation: 0,
            duration: 0.0,
            last: None,
        };
        // Paused, it decodes the first picture: what it is, and its size.
        set_state(&source.pipeline, gst::State::Paused)?;
        let first = source.frames.pull_preroll().map_err(|_| {
            failure(&source.pipeline).unwrap_or_else(|| "the file has no pictures".into())
        })?;
        let info = VideoInfo::from_caps(first.caps().ok_or("a picture of no kind")?)
            .map_err(|error| error.to_string())?;
        source.size = (info.width(), info.height());
        source.rotation = rotation(&source.pipeline);
        source.duration = source
            .pipeline
            .query_duration::<gst::ClockTime>()
            .map(seconds)
            .unwrap_or(0.0);
        Ok(source)
    }

    /// Before a flush: near the end, reads on to it, so the decoder isn't
    /// flushed as it hands over its last frames (`END_MARGIN`).
    fn settle(&self) {
        let Some(last) = self.last else {
            return;
        };
        if self.duration > 0.0 && last + END_MARGIN < self.duration {
            return;
        }
        while !self.frames.is_eos()
            && self
                .frames
                .try_pull_sample(gst::ClockTime::from_seconds(5))
                .is_some()
        {}
    }
}

impl FrameSource for Source {
    type Picture = Decoded;

    fn seek(&mut self, time: f64) -> Result<(), String> {
        self.settle();
        self.last = None;
        let flags = gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_BEFORE;
        self.pipeline
            .seek_simple(flags, clock_time(time))
            .map_err(|_| failure(&self.pipeline).unwrap_or_else(|| "couldn't seek a source".into()))
    }

    fn read(&mut self) -> Result<Option<Frame<Decoded>>, String> {
        let Ok(sample) = self.frames.pull_sample() else {
            if self.frames.is_eos() {
                return Ok(None);
            }
            return Err(
                failure(&self.pipeline).unwrap_or_else(|| "Couldn't decode a source".into())
            );
        };
        let buffer = sample.buffer().ok_or("a sample with no picture")?;
        let pts = buffer.pts().ok_or("a picture with no time")?;
        // The file's own time, as the editor counts it.
        let time = sample
            .segment()
            .and_then(|segment| segment.downcast_ref::<gst::ClockTime>())
            .and_then(|segment| segment.to_stream_time(pts))
            .unwrap_or(pts);
        let info = VideoInfo::from_caps(sample.caps().ok_or("a picture of no kind")?)
            .map_err(|error| error.to_string())?;
        self.last = Some(seconds(time));
        Ok(Some(Frame {
            time: seconds(time),
            picture: Decoded { sample, info },
        }))
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        self.settle();
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

/// How the file says its pictures are turned to be shown: clockwise, in
/// degrees, from the tags GStreamer read as it opened it.
fn rotation(pipeline: &gst::Pipeline) -> u32 {
    let Some(bus) = pipeline.bus() else {
        return 0;
    };
    let mut rotation = 0;
    while let Some(message) = bus.pop_filtered(&[gst::MessageType::Tag]) {
        if let gst::MessageView::Tag(tag) = message.view()
            && let Some(orientation) = tag.tags().get::<gst::tags::ImageOrientation>()
        {
            // "rotate-90", or flipped first ("flip-rotate-90"): the flip is
            // left as it is.
            rotation = match orientation.get().rsplit('-').next() {
                Some("90") => 90,
                Some("180") => 180,
                Some("270") => 270,
                _ => 0,
            };
        }
    }
    rotation
}

/// A decoded picture, in GStreamer's buffer.
pub struct Decoded {
    sample: gst::Sample,
    info: VideoInfo,
}

impl Picture for Decoded {
    fn read<T>(&self, read: impl FnOnce(&Pixels<'_>) -> T) -> Result<T, String> {
        let buffer = self.sample.buffer().ok_or("a sample with no picture")?;
        let frame = VideoFrameRef::from_buffer_ref_readable(buffer, &self.info)
            .map_err(|error| error.to_string())?;
        let data = frame.plane_data(0).map_err(|error| error.to_string())?;
        let stride = frame.plane_stride()[0];
        if stride <= 0 {
            return Err("a decoded picture stored upside down".into());
        }
        Ok(read(&Pixels {
            width: frame.width(),
            height: frame.height(),
            bytes_per_row: stride as u32,
            data,
        }))
    }
}

/// A source's frames from a time on: the one showing at each time asked,
/// each later than the last, or a seek (`frame_reader.rs`).
pub struct VideoReader {
    frames: FrameReader<Source>,
    rotation: u32,
}

impl VideoReader {
    pub fn open(location: &Path, time: f64) -> Result<Self, String> {
        let mut source = Source::open(location)?;
        let rotation = source.rotation;
        let frames = FrameReader::open(source.duration, time, |start| {
            if start > 0.0 {
                source.seek(start)?;
            }
            set_state(&source.pipeline, gst::State::Playing)?;
            Ok(source)
        })?;
        Ok(Self { frames, rotation })
    }

    /// How its pictures are turned to be shown: clockwise, in degrees.
    pub fn rotation(&self) -> u32 {
        self.rotation
    }

    /// The frame showing at `time`: the last one to start by then, or the
    /// first if none has. None if the source has no frames at all.
    pub fn frame_at(&mut self, time: f64) -> Result<Option<(f64, &Decoded)>, String> {
        self.frames.frame_at(time)
    }
}
