// An export that has stopped moving, told from one that's slow. The editor
// asks for each frame and waits for its answer; an answer lost on its way,
// or a page that has stopped running, leaves the two waiting for each other
// for ever, which happened a few times in some hundreds on GitHub's Macs.
//
// While a call isn't answered, the editor asks where the export has got
// (`Pulse::state`), and fails it if there's nothing being done
// (apps/web/src/export/native.ts). When it's the page that has stopped,
// nothing in the window can say so: the app hears regularly that the editor
// is alive, and once it doesn't, asks the user itself.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;

/// How often the editor is listened for.
pub const TICK: Duration = Duration::from_secs(5);

/// The ticks without a word from the editor after which its page has stopped:
/// five minutes, well past what holds one up (a long clip's effects), or how
/// rarely a hidden window's timers run. Counted, rather than timed, so that a
/// computer asleep doesn't add up.
pub const QUIET_TICKS: u32 = 60;

/// What's been asked of an export and done, counted.
#[derive(Default)]
pub struct Pulse {
    /// Calls from the editor.
    heard: AtomicU64,
    /// Messages handed to the export's thread.
    sent: AtomicU64,
    /// Messages it's done with.
    handled: AtomicU64,
}

/// Where an export has got, as the editor asks.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// It's done all it was asked.
    is_idle: bool,
    handled: u64,
    /// How it ended, once it has.
    ended: Option<Ended>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Ended {
    /// Why it failed, if it did.
    error: Option<String>,
}

impl State {
    /// An export that has ended, or is being finished.
    pub fn finishing(result: Option<&Result<(), String>>) -> Self {
        Self {
            is_idle: false,
            handled: 0,
            ended: result.map(|result| Ended {
                error: result.clone().err(),
            }),
        }
    }
}

impl Pulse {
    pub fn hear(&self) {
        self.heard.fetch_add(1, Ordering::Relaxed);
    }

    pub fn sent(&self) {
        self.sent.fetch_add(1, Ordering::Relaxed);
    }

    /// Whether that many messages were handed over.
    pub fn has_sent(&self, count: u64) -> bool {
        self.sent.load(Ordering::Relaxed) >= count
    }

    pub fn handled(&self) {
        self.handled.fetch_add(1, Ordering::Relaxed);
    }

    /// Whether it's done all it was asked. One done may be counted before
    /// it's counted as sent.
    fn is_idle(&self) -> bool {
        self.handled.load(Ordering::Relaxed) >= self.sent.load(Ordering::Relaxed)
    }

    /// Where it's got; `failure` says why it stopped, if it has.
    pub fn state(&self, failure: Option<String>) -> State {
        State {
            is_idle: self.is_idle(),
            handled: self.handled.load(Ordering::Relaxed),
            ended: failure.map(|error| Ended { error: Some(error) }),
        }
    }
}

/// Listens for the editor while `is_on` says, at each tick, that the export
/// is still being made: once it's been quiet for `limit` ticks with nothing
/// left to do, `ask`s whether to go on waiting. Ends when not, or with the
/// export.
pub fn listen(
    pulse: &Pulse,
    limit: u32,
    mut is_on: impl FnMut() -> bool,
    mut ask: impl FnMut() -> bool,
) {
    let mut heard = pulse.heard.load(Ordering::Relaxed);
    let mut quiet = 0;
    while is_on() {
        let now = pulse.heard.load(Ordering::Relaxed);
        if now != heard || !pulse.is_idle() {
            heard = now;
            quiet = 0;
            continue;
        }
        quiet += 1;
        if quiet >= limit {
            if !ask() {
                return;
            }
            quiet = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How many times it's asked in `ticks`, `each` run at each of them.
    fn asked(ticks: u32, limit: u32, each: impl Fn(&Pulse, u32), waits: bool) -> u32 {
        let pulse = Pulse::default();
        let mut tick = 0;
        let mut asked = 0;
        listen(
            &pulse,
            limit,
            || {
                tick += 1;
                each(&pulse, tick);
                tick <= ticks
            },
            || {
                asked += 1;
                waits
            },
        );
        asked
    }

    #[test]
    fn an_editor_heard_from_now_and_then_is_left_alone() {
        let each = |pulse: &Pulse, tick: u32| {
            if tick.is_multiple_of(9) {
                pulse.hear();
            }
        };
        assert_eq!(asked(100, 10, each, true), 0);
    }

    #[test]
    fn a_quiet_editor_is_asked_about_and_again_if_it_is_waited_for() {
        assert_eq!(asked(9, 10, |_, _| {}, true), 0);
        assert_eq!(asked(10, 10, |_, _| {}, true), 1);
        assert_eq!(asked(35, 10, |_, _| {}, true), 3);
        assert_eq!(asked(35, 10, |_, _| {}, false), 1);
    }

    #[test]
    fn an_export_still_at_work_is_not_given_up() {
        let each = |pulse: &Pulse, tick: u32| {
            if tick == 1 {
                pulse.sent();
            }
        };
        assert_eq!(asked(100, 10, each, true), 0);
    }

    #[test]
    fn it_is_idle_once_all_it_was_sent_is_done() {
        let pulse = Pulse::default();
        assert!(pulse.state(None).is_idle);
        pulse.sent();
        assert!(!pulse.state(None).is_idle);
        pulse.handled();
        let state = pulse.state(Some("the disk is full".into()));
        assert_eq!((state.is_idle, state.handled), (true, 1));
        assert_eq!(
            state.ended.unwrap().error.as_deref(),
            Some("the disk is full")
        );
    }

    #[test]
    fn the_editor_reads_the_state_as_it_is_sent() {
        let json = |state: &State| serde_json::to_string(state).unwrap();
        assert_eq!(
            json(&Pulse::default().state(None)),
            r#"{"isIdle":true,"handled":0,"ended":null}"#
        );
        assert_eq!(
            json(&State::finishing(None)),
            r#"{"isIdle":false,"handled":0,"ended":null}"#
        );
        assert_eq!(
            json(&State::finishing(Some(&Ok(())))),
            r#"{"isIdle":false,"handled":0,"ended":{"error":null}}"#
        );
    }
}
