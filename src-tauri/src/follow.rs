use crate::model::{HEAD_CAP, TAIL_BYTES};
use serde_json::Value;
use std::fs::{File, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, Instant};
#[cfg(not(unix))]
use std::time::{SystemTime, UNIX_EPOCH};

/// Incremental JSONL reader. Complete lines are `\n`-terminated. A pending
/// chunk is accepted only after the caller reports the file has been quiet for
/// one second and the chunk is one complete JSON value. Ending in `}` is not
/// enough.
#[derive(Debug)]
pub struct Assembler {
    buf: Vec<u8>,
    start: usize,
    quiet_after: Duration,
}

impl Default for Assembler {
    fn default() -> Self {
        Self::new()
    }
}

impl Assembler {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            start: 0,
            quiet_after: Duration::from_secs(1),
        }
    }

    #[cfg(test)]
    pub fn set_quiet_after(&mut self, quiet_after: Duration) {
        self.quiet_after = quiet_after;
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        self.take_lines()
    }

    pub fn poll_quiet(&mut self, quiet_for: Duration) -> Vec<String> {
        if quiet_for < self.quiet_after || self.start >= self.buf.len() {
            return Vec::new();
        }
        let pending = self.buf[self.start..].to_vec();
        if pending.is_empty() || std::str::from_utf8(&pending).is_err() {
            return Vec::new();
        }
        if serde_json::from_slice::<Value>(&pending).is_err() {
            return Vec::new();
        }
        self.start = self.buf.len();
        self.compact();
        decode_line(&pending).into_iter().collect()
    }

    fn take_lines(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        while let Some(rel) = self.buf[self.start..]
            .iter()
            .position(|byte| *byte == b'\n')
        {
            let end = self.start + rel;
            let raw = self.buf[self.start..end].to_vec();
            self.start = end + 1;
            if let Some(line) = decode_line(&raw) {
                out.push(line);
            }
        }
        self.compact();
        out
    }

    fn compact(&mut self) {
        if self.start > 64 * 1024 && self.start == self.buf.len() {
            self.buf.clear();
            self.start = 0;
        } else if self.start > 256 * 1024 {
            self.buf.drain(..self.start);
            self.start = 0;
        }
    }
}

fn decode_line(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileId {
    pub dev: u64,
    pub ino: u64,
}

pub fn file_id(meta: &Metadata) -> FileId {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        FileId {
            dev: meta.dev(),
            ino: meta.ino(),
        }
    }
    #[cfg(not(unix))]
    {
        let created = meta
            .created()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|dur| dur.as_secs())
            .unwrap_or(0);
        FileId {
            dev: meta.len(),
            ino: created,
        }
    }
}

pub fn advance_offset(start: u64, read: u64) -> u64 {
    start.saturating_add(read)
}

pub struct Opened {
    pub lines: Vec<String>,
    pub partial: bool,
    pub bytes_read: u64,
    pub offset: u64,
    pub assembler: Assembler,
    id: FileId,
    last_growth: Instant,
    file: File,
}

impl Opened {
    pub fn open(path: &Path, head_bytes: usize) -> std::io::Result<Self> {
        let mut file = File::open(path)?;
        let meta = file.metadata()?;
        let id = file_id(&meta);
        let len = meta.len();
        let head = head_bytes.min(HEAD_CAP) as u64;
        let mut lines = Vec::new();
        let mut bytes_read = 0u64;
        let now = Instant::now();
        if len <= TAIL_BYTES {
            let mut buf = Vec::new();
            let read = file.read_to_end(&mut buf)? as u64;
            bytes_read += read;
            let mut assembler = Assembler::new();
            lines.extend(assembler.push(&buf));
            return Ok(Self {
                lines,
                partial: false,
                bytes_read,
                offset: advance_offset(0, read),
                assembler,
                id,
                last_growth: now,
                file,
            });
        }

        if head > 0 {
            let take = head.min(len) as usize;
            let mut buf = vec![0u8; take];
            file.seek(SeekFrom::Start(0))?;
            file.read_exact(&mut buf)?;
            bytes_read += buf.len() as u64;
            let mut head_assembler = Assembler::new();
            lines.extend(head_assembler.push(&buf));
        }

        let tail_at = len - TAIL_BYTES;
        file.seek(SeekFrom::Start(tail_at))?;
        let mut buf = Vec::new();
        let read = file.read_to_end(&mut buf)? as u64;
        bytes_read += read;
        let mut assembler = Assembler::new();
        if let Some(cut) = buf.iter().position(|byte| *byte == b'\n') {
            lines.extend(assembler.push(&buf[cut + 1..]));
        }
        Ok(Self {
            lines,
            partial: true,
            bytes_read,
            offset: advance_offset(tail_at, read),
            assembler,
            id,
            last_growth: now,
            file,
        })
    }

    pub fn id(&self) -> &FileId {
        &self.id
    }

    #[cfg(test)]
    pub fn set_quiet_after(&mut self, quiet_after: Duration) {
        self.assembler.set_quiet_after(quiet_after);
    }

    pub fn poll(&mut self, now: Instant) -> std::io::Result<Vec<String>> {
        let len = self.file.metadata()?.len();
        if len < self.offset {
            self.offset = 0;
            self.assembler = Assembler::new();
            self.last_growth = now;
        }
        if len > self.offset {
            self.file.seek(SeekFrom::Start(self.offset))?;
            let mut buf = Vec::new();
            let read = self.file.read_to_end(&mut buf)? as u64;
            self.offset = advance_offset(self.offset, read);
            self.bytes_read = self.bytes_read.saturating_add(read);
            self.last_growth = now;
            return Ok(self.assembler.push(&buf));
        }
        let quiet_for = now.saturating_duration_since(self.last_growth);
        Ok(self.assembler.poll_quiet(quiet_for))
    }

    pub fn flush_quiet(&mut self) -> Vec<String> {
        self.assembler.poll_quiet(self.assembler.quiet_after)
    }
}

pub fn parse_json_line(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok()
}
