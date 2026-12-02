// HTTP/1.1, as much as MCP's Streamable HTTP needs from a server on
// 127.0.0.1: a request read whole (its headers, then, once they've been
// checked, the body its Content-Length says), and a reply, either whole or as
// server-sent events. Each connection answers one request and closes.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::time::{Duration, Instant};

// The most a request's line and headers may take, and its body.
const MAX_HEAD: usize = 16 * 1024;
const MAX_BODY: usize = 16 * 1024 * 1024;

// How long a client may take to send its request's line and headers, in
// all: until they're in, it isn't known to be one of the user's agents, and
// one that sends a byte now and then would hold its connection for ever.
const HEAD_TIMEOUT: Duration = Duration::from_secs(10);

// How long each read of an agent's request body may wait.
const READ_TIMEOUT: Duration = Duration::from_secs(30);

// What's let in, and for how long, of a request refused before its body was
// read, so that closing doesn't reset the connection before the client has
// read the refusal.
const LINGER: Duration = Duration::from_millis(500);
const LINGER_BYTES: usize = 64 * 1024;

pub struct Request {
    pub method: String,
    pub path: String,
    headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    /// A header's value, by its name in any case.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// Why a request couldn't be read: the status to answer with, if any.
#[derive(Debug)]
pub enum Refusal {
    /// Closed, or too slow: nothing to answer.
    Gone,
    /// Malformed or too big: 400 or 413.
    Status(u16, &'static str),
}

/// A connection, read by a deadline while its head comes in, then, for its
/// body, a read at a time.
pub struct Timed<'a> {
    stream: &'a TcpStream,
    deadline: Option<Instant>,
}

impl Read for Timed<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if let Some(deadline) = self.deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(std::io::ErrorKind::TimedOut.into());
            }
            self.stream.set_read_timeout(Some(left))?;
        }
        let mut stream = self.stream;
        stream.read(buffer)
    }
}

/// What a request is read from.
pub type Reader<'a> = BufReader<Timed<'a>>;

/// Reads a request's line and headers from `stream`: the request, its body
/// still to be read from the reader given back (`read_body`).
pub fn read_head(stream: &TcpStream) -> Result<(Request, Reader<'_>), Refusal> {
    read_head_by(stream, Instant::now() + HEAD_TIMEOUT)
}

/// `read_head`, the line and headers in by `deadline`.
fn read_head_by(stream: &TcpStream, deadline: Instant) -> Result<(Request, Reader<'_>), Refusal> {
    let mut reader = BufReader::new(Timed {
        stream,
        deadline: Some(deadline),
    });
    let mut head = 0usize;
    let mut line = String::new();
    let mut read_line = |line: &mut String| -> Result<(), Refusal> {
        line.clear();
        let count = (&mut reader)
            .take((MAX_HEAD - head + 1) as u64)
            .read_line(line)
            .map_err(|_| Refusal::Gone)?;
        if count == 0 {
            return Err(Refusal::Gone);
        }
        head += count;
        if head > MAX_HEAD {
            return Err(Refusal::Status(431, "Request Header Fields Too Large"));
        }
        Ok(())
    };
    read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let (Some(method), Some(path), Some(_version)) = (parts.next(), parts.next(), parts.next())
    else {
        return Err(Refusal::Status(400, "Bad Request"));
    };
    let (method, path) = (method.to_owned(), path.to_owned());
    let mut headers = Vec::new();
    loop {
        read_line(&mut line)?;
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        let Some((name, value)) = trimmed.split_once(':') else {
            return Err(Refusal::Status(400, "Bad Request"));
        };
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    let request = Request {
        method,
        path,
        headers,
        body: Vec::new(),
    };
    Ok((request, reader))
}

/// The body of `request`, whose head `reader` read: as long as its
/// Content-Length says, each read waiting up to READ_TIMEOUT.
pub fn read_body(reader: &mut Reader<'_>, request: &Request) -> Result<Vec<u8>, Refusal> {
    let timed = reader.get_mut();
    timed.deadline = None;
    timed
        .stream
        .set_read_timeout(Some(READ_TIMEOUT))
        .map_err(|_| Refusal::Gone)?;
    if request
        .header("Transfer-Encoding")
        .is_some_and(|value| !value.eq_ignore_ascii_case("identity"))
    {
        return Err(Refusal::Status(411, "Length Required"));
    }
    let length = match request.header("Content-Length") {
        Some(value) => value
            .parse::<usize>()
            .map_err(|_| Refusal::Status(400, "Bad Request"))?,
        None => 0,
    };
    if length > MAX_BODY {
        return Err(Refusal::Status(413, "Content Too Large"));
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).map_err(|_| Refusal::Gone)?;
    Ok(body)
}

/// A whole reply: its status, then `body` as `kind` (or none).
pub fn respond(
    mut stream: &TcpStream,
    status: u16,
    reason: &str,
    extra: &[(&str, &str)],
    kind: Option<&str>,
    body: &[u8],
) {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n",
        body.len()
    );
    if let Some(kind) = kind {
        head.push_str(&format!("Content-Type: {kind}\r\n"));
    }
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

/// A refusal, sent before the request's body was read: then what the client
/// is still sending is let in, a little and briefly, and dropped.
pub fn refuse(stream: &TcpStream, status: u16, reason: &str, extra: &[(&str, &str)]) {
    respond(stream, status, reason, extra, None, b"");
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(LINGER));
    let started = Instant::now();
    let mut reader = stream;
    let mut sink = [0u8; 4096];
    let mut left = LINGER_BYTES;
    while left > 0 && started.elapsed() < LINGER {
        match reader.read(&mut sink) {
            Ok(0) | Err(_) => break,
            Ok(count) => left = left.saturating_sub(count),
        }
    }
}

/// Turns a connection away at once, unread, as too many are being answered:
/// 503. Sent from the listener's thread, so it never waits on the client.
pub fn busy(stream: &TcpStream) {
    let _ = stream.set_nonblocking(true);
    respond(
        stream,
        503,
        "Service Unavailable",
        &[("Retry-After", "1")],
        None,
        b"",
    );
}

/// A reply of server-sent events: its head, after which each `event` is sent
/// as it comes, until the connection closes.
pub fn start_events(mut stream: &TcpStream) -> std::io::Result<()> {
    stream.write_all(
        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
    )?;
    stream.flush()
}

/// One server-sent event: a JSON message.
pub fn event(mut stream: &TcpStream, message: &serde_json::Value) -> std::io::Result<()> {
    stream.write_all(format!("event: message\ndata: {message}\n\n").as_bytes())?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::{Refusal, read_body, read_head, read_head_by};
    use std::io::Write;
    use std::net::{TcpListener, TcpStream};
    use std::thread;
    use std::time::{Duration, Instant};

    /// A client connected to a server: both ends.
    fn connected() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (client, server)
    }

    /// What `read_request` makes of `raw`, sent by a client.
    fn read(raw: &[u8]) -> Result<super::Request, Refusal> {
        let (mut client, server) = connected();
        client.write_all(raw).unwrap();
        client.shutdown(std::net::Shutdown::Write).unwrap();
        let (mut request, mut reader) = read_head(&server)?;
        request.body = read_body(&mut reader, &request)?;
        Ok(request)
    }

    #[test]
    fn reads_the_head_and_the_body_it_says() {
        let request = read(
            b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:9\r\ncontent-length: 5\r\nAuthorization: Bearer x\r\n\r\nhello",
        )
        .unwrap();
        assert_eq!(
            (request.method.as_str(), request.path.as_str()),
            ("POST", "/mcp")
        );
        assert_eq!(request.header("Content-Length"), Some("5"));
        assert_eq!(request.header("authorization"), Some("Bearer x"));
        assert_eq!(request.body, b"hello");
    }

    #[test]
    fn refuses_what_it_wont_read() {
        assert!(matches!(
            read(b"POST /mcp HTTP/1.1\r\nContent-Length: 99999999999\r\n\r\n"),
            Err(Refusal::Status(413, _))
        ));
        assert!(matches!(
            read(b"POST /mcp HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n"),
            Err(Refusal::Status(411, _))
        ));
        let mut huge = b"GET / HTTP/1.1\r\n".to_vec();
        huge.extend(std::iter::repeat_n(b'x', 20_000));
        assert!(matches!(read(&huge), Err(Refusal::Status(431, _))));
        assert!(matches!(
            read(b"nonsense\r\n\r\n"),
            Err(Refusal::Status(400, _))
        ));
    }

    #[test]
    fn gives_up_on_a_head_sent_a_byte_at_a_time() {
        let (mut client, server) = connected();
        // Each byte well within the time a read may wait.
        let dripping = thread::spawn(move || {
            for byte in b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:9\r\n" {
                if client.write_all(&[*byte]).is_err() {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
        });
        let started = Instant::now();
        let read = read_head_by(&server, started + Duration::from_millis(300));
        assert!(matches!(read, Err(Refusal::Gone)));
        assert!(started.elapsed() < Duration::from_secs(1));
        drop(server);
        dripping.join().unwrap();
    }

    #[test]
    fn an_agents_body_isnt_held_to_the_heads_deadline() {
        let (mut client, server) = connected();
        client
            .write_all(b"POST /mcp HTTP/1.1\r\nContent-Length: 5\r\n\r\n")
            .unwrap();
        let (request, mut reader) =
            read_head_by(&server, Instant::now() + Duration::from_millis(200)).unwrap();
        let late = thread::spawn(move || {
            thread::sleep(Duration::from_millis(400));
            client.write_all(b"hello").unwrap();
            client
        });
        assert_eq!(read_body(&mut reader, &request).unwrap(), b"hello");
        late.join().unwrap();
    }
}
