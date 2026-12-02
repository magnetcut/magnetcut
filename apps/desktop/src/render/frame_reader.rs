// Which of a source's frames shows at each time the export asks for: the
// same on every system, over each one's own decoder (`decode.rs` with
// AVFoundation, `windows/decode.rs` and `linux/decode.rs`).

// The tolerance between a time asked for and a frame's: far under a frame.
const EPSILON: f64 = 1e-4;

// How far ahead decoding on is quicker than seeking.
const SEEK_AHEAD: f64 = 2.0;

// Reading starts at least this long before a source's end, so as to find its
// last frame, which starts before the end by its own duration.
const LAST_SEEK: f64 = 1.0;

/// A decoded picture, and when it shows, in seconds.
pub struct Frame<P> {
    pub time: f64,
    pub picture: P,
}

/// A source's decoder, as a system has it.
pub trait FrameSource {
    type Picture;

    /// Reading on from the key frame before `time`: the frames before it
    /// come first.
    fn seek(&mut self, time: f64) -> Result<(), String>;

    /// The next frame, None at the end.
    fn read(&mut self) -> Result<Option<Frame<Self::Picture>>, String>;
}

/// A source's frames from a time on: the one showing at each time asked,
/// each later than the last, or a seek.
pub struct FrameReader<S: FrameSource> {
    source: S,
    /// Where reading started, and the frames either side of the time last asked.
    start: f64,
    current: Option<Frame<S::Picture>>,
    next: Option<Frame<S::Picture>>,
    is_done: bool,
    /// Where reading may start and still find a frame: before the last.
    latest_start: f64,
}

impl<S: FrameSource> FrameReader<S> {
    /// A source whose frames end by `end`, read from `time`, though never so
    /// late as to miss its last frame: `open` opens it, reading from there.
    pub fn open(
        end: f64,
        time: f64,
        open: impl FnOnce(f64) -> Result<S, String>,
    ) -> Result<Self, String> {
        // Never before the start, in a source shorter than `LAST_SEEK`.
        let latest_start = (end - LAST_SEEK).max(0.0);
        let start = time.min(latest_start);
        Ok(Self {
            source: open(start)?,
            start,
            current: None,
            next: None,
            is_done: false,
            latest_start,
        })
    }

    /// The frame showing at `time`: the last one to start by then, or the
    /// first if none has. None if the source has no frames at all.
    pub fn frame_at(&mut self, time: f64) -> Result<Option<(f64, &S::Picture)>, String> {
        let current_time = self.current.as_ref().map(|frame| frame.time);
        let is_behind = time + EPSILON < current_time.unwrap_or(self.start);
        let is_far_ahead = current_time.is_some_and(|current| time > current + SEEK_AHEAD);
        if is_behind || is_far_ahead {
            self.seek(time)?;
        }
        if self.current.is_none() && self.next.is_none() {
            self.next = self.read()?;
        }
        while let Some(next) = self.next.take() {
            if next.time > time + EPSILON && self.current.is_some() {
                self.next = Some(next);
                break;
            }
            self.current = Some(next);
            self.next = self.read()?;
        }
        Ok(self
            .current
            .as_ref()
            .map(|frame| (frame.time, &frame.picture)))
    }

    fn seek(&mut self, time: f64) -> Result<(), String> {
        // Past the end, from before the last frame, to show it.
        let time = time.min(self.latest_start);
        self.source.seek(time)?;
        self.start = time;
        self.current = None;
        self.next = None;
        self.is_done = false;
        Ok(())
    }

    fn read(&mut self) -> Result<Option<Frame<S::Picture>>, String> {
        if self.is_done {
            return Ok(None);
        }
        let frame = self.source.read();
        // At the end, or failed: the decoder isn't asked again till a seek.
        self.is_done = !matches!(frame, Ok(Some(_)));
        frame
    }
}

#[cfg(test)]
mod tests {
    use super::{EPSILON, Frame, FrameReader, FrameSource, LAST_SEEK, SEEK_AHEAD};

    /// A decoder of frames at `times`, a key frame every `key_every`, whose
    /// pictures are their numbers.
    struct Fake {
        times: Vec<f64>,
        key_every: usize,
        /// The next frame read.
        at: usize,
        /// Where it was opened, and each seek since.
        opened_at: f64,
        seeks: Vec<f64>,
        reads: usize,
        /// Reads that fail, by the read's number from 1.
        failing: Option<usize>,
    }

    impl Fake {
        /// Frames at 30 a second, for `seconds`, a key frame each second.
        fn new(seconds: usize) -> Self {
            Self {
                times: (0..seconds * 30).map(|i| i as f64 / 30.0).collect(),
                key_every: 30,
                at: 0,
                opened_at: 0.0,
                seeks: Vec::new(),
                reads: 0,
                failing: None,
            }
        }

        /// The key frame before `time`: the first, before any.
        fn key_before(&self, time: f64) -> usize {
            let at = self.times.iter().take_while(|&&t| t <= time).count();
            at.saturating_sub(1) / self.key_every * self.key_every
        }

        fn open(mut self, end: f64, time: f64) -> FrameReader<Self> {
            FrameReader::open(end, time, |start| {
                self.at = self.key_before(start);
                self.opened_at = start;
                Ok(self)
            })
            .unwrap()
        }
    }

    impl FrameSource for Fake {
        type Picture = usize;

        fn seek(&mut self, time: f64) -> Result<(), String> {
            self.seeks.push(time);
            self.at = self.key_before(time);
            Ok(())
        }

        fn read(&mut self) -> Result<Option<Frame<usize>>, String> {
            self.reads += 1;
            if self.failing == Some(self.reads) {
                return Err("a damaged frame".into());
            }
            let Some(&time) = self.times.get(self.at) else {
                return Ok(None);
            };
            self.at += 1;
            Ok(Some(Frame {
                time,
                picture: self.at - 1,
            }))
        }
    }

    /// The number of the frame showing at `time`.
    fn shown(reader: &mut FrameReader<Fake>, time: f64) -> usize {
        *reader.frame_at(time).unwrap().unwrap().1
    }

    #[test]
    fn decodes_on_to_the_frame_showing() {
        let mut reader = Fake::new(10).open(10.0, 0.0);
        assert_eq!(reader.frame_at(0.5).unwrap(), Some((0.5, &15)));
        // Between two frames, the one showing.
        assert_eq!(shown(&mut reader, 0.52), 15);
        assert_eq!(shown(&mut reader, 0.55), 16);
        assert!(reader.source.seeks.is_empty());
    }

    #[test]
    fn a_frame_starts_within_the_tolerance() {
        let mut reader = Fake::new(10).open(10.0, 0.0);
        // Frame 15 starts at 0.5.
        assert_eq!(shown(&mut reader, 0.5 - 2.0 * EPSILON), 14);
        assert_eq!(shown(&mut reader, 0.5 - EPSILON / 2.0), 15);
        // A hair before the frame showing is still it, with no seek.
        assert_eq!(shown(&mut reader, 0.5 - EPSILON / 2.0), 15);
        assert!(reader.source.seeks.is_empty());
        // Further back, a seek.
        assert_eq!(shown(&mut reader, 0.5 - 2.0 * EPSILON), 14);
        assert_eq!(reader.source.seeks, [0.5 - 2.0 * EPSILON]);
    }

    #[test]
    fn decodes_on_nearby_and_seeks_far_ahead_or_back() {
        let mut reader = Fake::new(10).open(10.0, 0.0);
        assert_eq!(shown(&mut reader, 1.0), 30);
        // As far ahead as `SEEK_AHEAD`, decoded on.
        assert_eq!(shown(&mut reader, 1.0 + SEEK_AHEAD), 90);
        assert!(reader.source.seeks.is_empty());
        // Further, a seek, decoding on from the key frame before.
        let (far, reads) = (3.0 + SEEK_AHEAD + 0.1, reader.source.reads);
        assert_eq!(shown(&mut reader, far), 153);
        assert_eq!(reader.source.seeks, [far]);
        assert_eq!(reader.source.reads - reads, 5);
        // Back, a seek.
        assert_eq!(shown(&mut reader, 4.0), 120);
        assert_eq!(reader.source.seeks, [far, 4.0]);
    }

    #[test]
    fn past_the_end_shows_the_last_frame() {
        let mut reader = Fake::new(10).open(10.0, 0.0);
        assert_eq!(shown(&mut reader, 1.0), 30);
        // Read from before the last frame, not from where it was asked.
        assert_eq!(shown(&mut reader, 20.0), 299);
        assert_eq!(reader.source.seeks, [10.0 - LAST_SEEK]);
        // At the end, the decoder isn't asked again.
        let reads = reader.source.reads;
        assert_eq!(shown(&mut reader, 10.5), 299);
        assert_eq!(reader.source.reads, reads);
        assert_eq!(reader.source.seeks.len(), 1);
    }

    #[test]
    fn opens_where_asked_or_before_the_last_frame() {
        let mut reader = Fake::new(10).open(10.0, 0.7);
        assert_eq!(reader.source.opened_at, 0.7);
        assert_eq!(shown(&mut reader, 0.7), 21);
        assert!(reader.source.seeks.is_empty());

        let mut reader = Fake::new(10).open(10.0, 20.0);
        assert_eq!(reader.source.opened_at, 10.0 - LAST_SEEK);
        assert_eq!(shown(&mut reader, 20.0), 299);
        assert!(reader.source.seeks.is_empty());
    }

    #[test]
    fn a_source_shorter_than_the_last_seek_is_read_from_its_start() {
        let mut fake = Fake::new(1);
        fake.times.truncate(15);
        let mut reader = fake.open(0.5, 0.3);
        assert_eq!(reader.source.opened_at, 0.0);
        assert_eq!(shown(&mut reader, 5.0), 14);
        // Back, a seek to its start, not before it.
        assert_eq!(shown(&mut reader, 0.1), 3);
        assert_eq!(reader.source.seeks, [0.0]);
    }

    #[test]
    fn before_the_first_frame_shows_the_first() {
        let mut fake = Fake::new(1);
        fake.times = vec![0.05, 0.1, 0.15];
        let mut reader = fake.open(0.2, 0.0);
        assert_eq!(reader.frame_at(0.0).unwrap(), Some((0.05, &0)));
        assert_eq!(shown(&mut reader, 0.12), 1);
    }

    #[test]
    fn a_source_with_no_frames_shows_none() {
        let mut reader = Fake::new(0).open(0.0, 0.0);
        assert_eq!(reader.frame_at(0.0).unwrap(), None);
        assert_eq!(reader.frame_at(1.0).unwrap(), None);
        assert_eq!(reader.source.reads, 1);
    }

    #[test]
    fn a_failed_decoder_is_not_asked_again_till_a_seek() {
        let mut fake = Fake::new(10);
        fake.failing = Some(3);
        let mut reader = fake.open(10.0, 0.0);
        assert!(reader.frame_at(0.5).is_err());
        let reads = reader.source.reads;
        assert_eq!(shown(&mut reader, 0.5), 1);
        assert_eq!(reader.source.reads, reads);
        // A seek reads again.
        assert_eq!(shown(&mut reader, 5.0), 150);
    }
}
