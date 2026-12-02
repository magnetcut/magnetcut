// A source's pictures, decoded by AVFoundation (in hardware, where there's a
// decoder for the codec) in the order the export asks for them.

use std::path::Path;

use super::av::{any, av, bridged, describe, dictionary, file_url, seconds, to_seconds};
use super::frame_reader::{Frame, FrameReader, FrameSource};
use super::settings::SourceInfo;
use super::turn::Turner;
use objc2::rc::Retained;
use objc2_av_foundation::{
    AVAssetReader, AVAssetReaderStatus, AVAssetReaderTrackOutput, AVAssetTrack, AVMediaTypeVideo,
    AVURLAsset, AVVideoColorPrimaries_ITU_R_709_2, AVVideoColorPrimariesKey,
    AVVideoColorPropertiesKey, AVVideoTransferFunction_ITU_R_709_2, AVVideoTransferFunctionKey,
    AVVideoYCbCrMatrix_ITU_R_709_2, AVVideoYCbCrMatrixKey,
};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{CMTimeRange, kCMTimePositiveInfinity};
use objc2_core_video::{
    CVPixelBuffer, kCVPixelBufferIOSurfacePropertiesKey, kCVPixelBufferMetalCompatibilityKey,
    kCVPixelBufferPixelFormatTypeKey, kCVPixelFormatType_32BGRA,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString};

/// What a source is, if AVFoundation can decode its pictures.
pub fn probe(location: &Path) -> Result<Option<SourceInfo>, String> {
    let asset = open_asset(location)?;
    let Some(track) = video_track(&asset)? else {
        return Ok(None);
    };
    // The synchronous properties: on the export's thread, waiting is fine.
    #[allow(deprecated)]
    let (decodable, size) = unsafe { (track.isDecodable(), track.naturalSize()) };
    if !decodable {
        return Ok(None);
    }
    let rotation = rotation(&track);
    let (width, height) = Turner::shown_size(
        (size.width.round() as u32, size.height.round() as u32),
        rotation,
    );
    Ok(Some(SourceInfo {
        width,
        height,
        rotation,
    }))
}

pub(super) fn open_asset(location: &Path) -> Result<Retained<AVURLAsset>, String> {
    let url = file_url(location)?;
    Ok(unsafe { AVURLAsset::URLAssetWithURL_options(&url, None) })
}

/// How the track's pictures are turned to be shown: clockwise, in degrees,
/// to the nearest quarter turn.
fn rotation(track: &AVAssetTrack) -> u32 {
    #[allow(deprecated)]
    let transform = unsafe { track.preferredTransform() };
    let degrees = transform.b.atan2(transform.a).to_degrees();
    ((degrees / 90.0).round() as i32).rem_euclid(4) as u32 * 90
}

fn video_track(asset: &AVURLAsset) -> Result<Option<Retained<AVAssetTrack>>, String> {
    #[allow(deprecated)]
    let tracks = unsafe { asset.tracksWithMediaType(av!(AVMediaTypeVideo)) };
    Ok(tracks.firstObject())
}

/// A source's frames from a time on: the one showing at each time asked,
/// each later than the last, or a seek (`frame_reader.rs`).
pub struct VideoReader {
    frames: FrameReader<Source>,
    rotation: u32,
}

impl VideoReader {
    pub fn open(location: &Path, time: f64) -> Result<Self, String> {
        let asset = open_asset(location)?;
        let track = video_track(&asset)?.ok_or("the file has no pictures")?;
        #[allow(deprecated)]
        let range = unsafe { track.timeRange() };
        let end = to_seconds(range.start) + to_seconds(range.duration);
        let rotation = rotation(&track);
        let frames = FrameReader::open(end, time, |start| {
            let (reader, output) = start_reading(&asset, &track, start)?;
            Ok(Source {
                asset,
                track,
                reader,
                output,
            })
        })?;
        Ok(Self { frames, rotation })
    }

    /// How its pictures are turned to be shown: clockwise, in degrees.
    pub fn rotation(&self) -> u32 {
        self.rotation
    }

    /// The frame showing at `time`: the last one to start by then, or the
    /// first if none has. None if the source has no frames at all.
    pub fn frame_at(&mut self, time: f64) -> Result<Option<(f64, &CVPixelBuffer)>, String> {
        let frame = self.frames.frame_at(time)?;
        Ok(frame.map(|(time, pixels)| (time, &**pixels)))
    }
}

/// A source's track, read from a time on.
struct Source {
    asset: Retained<AVURLAsset>,
    track: Retained<AVAssetTrack>,
    reader: Retained<AVAssetReader>,
    output: Retained<AVAssetReaderTrackOutput>,
}

impl FrameSource for Source {
    type Picture = CFRetained<CVPixelBuffer>;

    fn seek(&mut self, time: f64) -> Result<(), String> {
        unsafe { self.reader.cancelReading() };
        let (reader, output) = start_reading(&self.asset, &self.track, time)?;
        self.reader = reader;
        self.output = output;
        Ok(())
    }

    fn read(&mut self) -> Result<Option<Frame<Self::Picture>>, String> {
        while let Some(sample) = unsafe { self.output.copyNextSampleBuffer() } {
            // Samples without a picture (markers) are skipped.
            let Some(pixels) = (unsafe { sample.image_buffer() }) else {
                continue;
            };
            let time = to_seconds(unsafe { sample.presentation_time_stamp() });
            return Ok(Some(Frame {
                time,
                picture: pixels,
            }));
        }
        if unsafe { self.reader.status() } == AVAssetReaderStatus::Failed {
            let error = unsafe { self.reader.error() };
            return Err(describe(error, "Couldn't decode a source"));
        }
        Ok(None)
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        unsafe { self.reader.cancelReading() };
    }
}

fn start_reading(
    asset: &AVURLAsset,
    track: &AVAssetTrack,
    time: f64,
) -> Result<(Retained<AVAssetReader>, Retained<AVAssetReaderTrackOutput>), String> {
    let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(asset) }
        .map_err(|error| describe(Some(error), "Couldn't read a source"))?;
    // BGRA, the compositor's own order, in memory the GPU can read.
    let format = NSNumber::new_u32(kCVPixelFormatType_32BGRA);
    let yes = NSNumber::new_bool(true);
    let surface = NSDictionary::<NSString>::new();
    // HD's colours, which the compositor works in: a source in others, HDR
    // among them, is converted (and tone mapped) as it's decoded.
    let colors = dictionary(&[
        (
            av!(AVVideoColorPrimariesKey),
            any(av!(AVVideoColorPrimaries_ITU_R_709_2)),
        ),
        (
            av!(AVVideoTransferFunctionKey),
            any(av!(AVVideoTransferFunction_ITU_R_709_2)),
        ),
        (
            av!(AVVideoYCbCrMatrixKey),
            any(av!(AVVideoYCbCrMatrix_ITU_R_709_2)),
        ),
    ]);
    let settings = unsafe {
        dictionary(&[
            (bridged(kCVPixelBufferPixelFormatTypeKey), any(&format)),
            (bridged(kCVPixelBufferMetalCompatibilityKey), any(&yes)),
            (bridged(kCVPixelBufferIOSurfacePropertiesKey), any(&surface)),
            (av!(AVVideoColorPropertiesKey), any(&colors)),
        ])
    };
    let output = unsafe {
        AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(
            track,
            Some(&settings),
        )
    };
    unsafe {
        // The decoder's own buffers, not copies.
        output.setAlwaysCopiesSampleData(false);
        reader.addOutput(&output);
        reader.setTimeRange(CMTimeRange {
            start: seconds(time.max(0.0)),
            duration: kCMTimePositiveInfinity,
        });
    }
    if !unsafe { reader.startReading() } {
        let error = unsafe { reader.error() };
        return Err(describe(error, "Couldn't read a source"));
    }
    Ok((reader, output))
}
