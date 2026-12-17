//! Konsole and Yakuake read Kitty IDs with QString::toInt. OpenTUI 0.9.15 uses the full u32
//! range. Adapt only the full-screen local host's quiet inline graphics, not process stdout.
#![allow(unsafe_code)]

use opentui::sys;
use std::cell::RefCell;
use std::ffi::c_void;
use std::io;

thread_local! {
    static OUTPUT: RefCell<Option<(sys::ot_handle, Output)>> = const { RefCell::new(None) };
}

pub(crate) fn bind(session: sys::ot_handle) {
    OUTPUT.with_borrow_mut(|slot| {
        if slot.as_ref().is_none_or(|(id, _)| *id != session) {
            *slot = Some((session, Output::default()));
        }
    });
}

unsafe extern "C" {
    #[link_name = "__real_ot_session_drain_stdout"]
    fn original(
        ctx: *mut sys::ot_context,
        session: *const sys::ot_handle,
        limit: u32,
        written: *mut u32,
    ) -> sys::ot_status;
}

// SAFETY: build.rs wraps just this symbol in the Linux executable. This signature is the
// pinned opentui.h ABI. Both drains take the same session, budget and byte-count pointer.
#[unsafe(no_mangle)]
unsafe extern "C" fn __wrap_ot_session_drain_stdout(
    ctx: *mut sys::ot_context,
    session: *const sys::ot_handle,
    limit: u32,
    written: *mut u32,
) -> sys::ot_status {
    OUTPUT.with_borrow_mut(|slot| {
        // SAFETY: the OpenTUI caller passes a live handle for the duration of the call.
        if let Some((id, output)) = slot
            && Some(&*id) == unsafe { session.as_ref() }
        {
            // SAFETY: drain_output calls the writer synchronously and never retains user_data.
            return unsafe {
                sys::ot_session_drain_output(
                    ctx,
                    session,
                    limit,
                    written,
                    std::ptr::from_mut(output).cast(),
                    Some(write),
                )
            };
        }
        // SAFETY: forward the unmodified arguments to the original ABI function.
        unsafe { original(ctx, session, limit, written) }
    })
}

unsafe extern "C" fn write(data: *mut c_void, bytes: *const u8, len: u32) -> i64 {
    // SAFETY: the synchronous callback has exclusive access to the Output borrowed above.
    let output = unsafe { &mut *data.cast::<Output>() };
    // SAFETY: OpenTUI supplies a non-empty read-only output span valid throughout this call.
    let input = unsafe { std::slice::from_raw_parts(bytes, len as usize) };
    match output.drain(input, |chunk| rustix::io::write(io::stdout(), chunk).map_err(io::Error::from)) {
        Ok(n) => n as i64,
        Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted) => 0,
        Err(_) => -1,
    }
}

const START: &[u8] = b"\x1b_Ga=";
const MAX_HEADER: usize = 160;

#[derive(Default)]
struct Output {
    matched: usize,
    header: Header,
}

impl Output {
    fn drain(&mut self, bytes: &[u8], write: impl FnOnce(&[u8]) -> io::Result<usize>) -> io::Result<usize> {
        // Forward text, pixel payloads and continuation chunks directly. A short write or a
        // native span boundary can split even the five-byte APC introducer.
        if self.matched < START.len() {
            let rest = &START[self.matched..];
            let n = rest.len().min(bytes.len());
            if self.matched != 0 && bytes[..n] == rest[..n] {
                let written = write(&bytes[..n])?;
                self.matched += written;
                return Ok(written);
            }
            let bytes = &bytes[..bytes.len().min(16384)];
            let end = memchr::memmem::find(bytes, START).map_or(bytes.len(), |i| i + START.len());
            let written = write(&bytes[..end])?;
            self.matched = (1..=START.len()).rev().find(|&n| bytes[..written].ends_with(&START[..n])).unwrap_or(0);
            return Ok(written);
        }

        // Acknowledge only the prefix actually delivered (OpenTUI drainOutput contract).
        // Encode into a copy of the parser; on a short write advance by exactly that prefix.
        let mut wire = [0; MAX_HEADER];
        let mut next = self.header;
        let (input, size) = next.encode(bytes, &mut wire);
        let written = write(&wire[..size])?;
        let consumed = if written == size {
            self.header = next;
            input
        } else {
            self.header.encode(bytes, &mut wire[..written]).0
        };
        if self.header.done {
            self.header = Header::default();
            self.matched = usize::from(bytes[consumed - 1] == 0x1b);
        }
        Ok(consumed)
    }
}

// Only the inline upload, placement and delete forms emitted by terminal-image.zig.
// File probes (a=t,t=f), queries, continuation chunks and payloads are not ID-mapped.
#[derive(Clone, Copy, Default)]
struct Header {
    prefix: [u8; 4],
    len: usize,
    field: u8,
    position: usize,
    first: Option<u8>,
    done: bool,
}

impl Header {
    fn encode(&mut self, bytes: &[u8], wire: &mut [u8]) -> (usize, usize) {
        let mut input = 0;
        let mut size = 0;
        while input < bytes.len() && size < wire.len() && !self.done {
            let byte = bytes[input];
            // Restore the displaced digit before the delimiter for IDs shorter than 10 digits.
            if !byte.is_ascii_digit()
                && let Some(first) = self.first.take()
                && self.position < b"i=".len() + 10
            {
                wire[size] = first;
                size += 1;
                continue;
            }
            wire[size] = self.push(byte);
            size += 1;
            input += 1;
        }
        (input, size)
    }

    // No lookahead: a span may end after the first digit. Emit 1 followed by the remaining
    // digits. For 1..9 digits rotate the displaced digit to the end (123 -> 1231). For ten
    // digits keep only the last nine: live IDs are one salt + a 26-bit placement number, so
    // they cannot be a billion apart. At the 9/10-digit boundary the shorter IDs rotate near
    // 2 billion and the longer ones map near 1 billion. Clipped p=2^31+run stays disjoint
    // from ordinary p <= 2^26-1. Zero is reserved and never remapped.
    fn push(&mut self, byte: u8) -> u8 {
        if self.len < self.prefix.len() {
            self.prefix[self.len] = byte;
        }
        self.len += 1;
        self.done = matches!(byte, b';' | 0x1b) || self.len == MAX_HEADER;
        if self.len == self.prefix.len() && !matches!(&self.prefix, b"t,f=" | b"p,i=" | b"d,d=") {
            self.done = true;
        }
        if byte == b',' {
            self.position = 0;
            self.field = 0;
            return byte;
        }
        self.position += 1;
        match self.position {
            1 => self.field = byte,
            2 if byte != b'=' => self.field = 0,
            3 if matches!(self.field, b'i' | b'p') && matches!(byte, b'1'..=b'9') => {
                self.first = Some(byte);
                return b'1';
            }
            _ => {}
        }
        byte
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render(input: &[u8], span: usize, limit: usize) -> Vec<u8> {
        let mut output = Output::default();
        let mut tty = Vec::new();
        let mut blocked = true;
        for mut bytes in input.chunks(span) {
            while !bytes.is_empty() {
                let before = tty.len();
                let result = output.drain(bytes, |chunk| {
                    blocked = !blocked;
                    if blocked {
                        return Err(io::ErrorKind::WouldBlock.into());
                    }
                    let n = limit.min(chunk.len());
                    tty.extend_from_slice(&chunk[..n]);
                    Ok(n)
                });
                match result {
                    Ok(n) => {
                        assert!(before < tty.len() && n <= tty.len() - before);
                        bytes = &bytes[n..];
                    }
                    Err(e) => assert_eq!(e.kind(), io::ErrorKind::WouldBlock),
                }
            }
        }
        tty
    }

    #[test]
    fn same_id_across_upload_placement_clipped_runs_and_deletion() {
        let original = concat!(
            "text\x1b_Ga=t,f=24,s=855,v=140,i=2298196368,m=1,q=2;YWJj\x1b\\",
            "\x1b_Gm=0,q=2;ZGVm\x1b\\\x1b[2;4H\x1b_Ga=p,i=2298196368,p=2147483648,c=53,r=13,z=-1073741823,q=2\x1b\\",
            "\x1b_Ga=d,d=i,i=2298196368,p=2147483648,q=2\x1b\\\x1b_Ga=d,d=I,i=2298196368,q=2\x1b\\end",
        );
        let mapped = original.replace("2298196368", "1298196368").replace("2147483648", "1147483648");
        for size in 1..=original.len() {
            assert_eq!(render(original.as_bytes(), size, 3), mapped.as_bytes());
        }
    }

    #[test]
    fn short_ids_are_streamed_without_acknowledging_unwritten_bytes() {
        let original = b"\x1b_Ga=t,f=100,i=923456789,m=0,q=2;abc\x1b\\\x1b_Ga=p,i=923456789,p=2,q=2\x1b\\";
        let mapped = b"\x1b_Ga=t,f=100,i=1234567899,m=0,q=2;abc\x1b\\\x1b_Ga=p,i=1234567899,p=12,q=2\x1b\\";
        for size in 1..=original.len() {
            assert_eq!(render(original, size, 1), mapped);
        }
    }

    #[test]
    fn only_inline_graphics_ids_change() {
        let data = concat!(
            "i=4294967295,p=2147483648\x1b[38;2;0;0;0m\x1b_Ga=q,i=4294967295,q=2;AA==\x1b\\",
            "\x1b_Ga=t,t=f,i=4294967295,q=0;ZmlsZQ==\x1b\\\x1b_Ga=p,i=0,p=0,q=2\x1b\\",
        );
        let data = format!("{data}\x1b_Ga=t,i=4294967295,{},q=2;AA==\x1b\\", "x".repeat(200));
        assert_eq!(render(data.as_bytes(), 7, 1), data.as_bytes());
    }

    #[test]
    fn live_id_ranges_stay_distinct_even_across_a_billion_boundary() {
        for salt in [1, 983_456_789, 1_999_999_998, 2_147_483_645, 2_999_999_999, 3_999_999_999, 4_227_858_431] {
            let mut ids = std::collections::HashSet::new();
            for offset in [1u32, 2, 3, 0x03ff_ffff] {
                let packet = format!("\x1b_Ga=p,i={},p=1,q=2\x1b\\", salt + offset);
                let header = String::from_utf8(render(packet.as_bytes(), 3, 1)).unwrap();
                let id = header[START.len() + 4..].split(',').next().unwrap().parse::<i32>().unwrap();
                assert!(id > 0 && ids.insert(id));
            }
        }
    }
}
