//! herdr-core framed mode: [channel u32 LE][kind u8][len u32 LE][payload].

pub const KIND_DATA: u8 = 0;
pub const KIND_CLOSE: u8 = 2;
pub const KIND_RESIZE: u8 = 3;

const HEADER: usize = 9;

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub channel: u32,
    pub kind: u8,
    pub payload: Vec<u8>,
}

pub fn encode(f: &Frame) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER + f.payload.len());
    out.extend_from_slice(&f.channel.to_le_bytes());
    out.push(f.kind);
    out.extend_from_slice(&(f.payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&f.payload);
    out
}

pub fn resize_payload(cols: u16, rows: u16) -> Vec<u8> {
    let mut out = cols.to_le_bytes().to_vec();
    out.extend_from_slice(&rows.to_le_bytes());
    out
}

/// Streaming decoder: feed bytes as they arrive, get whole frames back.
#[derive(Default)]
pub struct Decoder {
    buf: Vec<u8>,
}

impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<Frame> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        let mut at = 0;
        while self.buf.len() - at >= HEADER {
            let h = &self.buf[at..at + HEADER];
            let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
            if self.buf.len() - at < HEADER + len {
                break;
            }
            out.push(Frame {
                channel: u32::from_le_bytes([h[0], h[1], h[2], h[3]]),
                kind: h[4],
                payload: self.buf[at + HEADER..at + HEADER + len].to_vec(),
            });
            at += HEADER + len;
        }
        self.buf.drain(..at);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        let f = Frame { channel: 7, kind: KIND_DATA, payload: b"hi".to_vec() };
        let bytes = encode(&f);
        assert_eq!(bytes, [7, 0, 0, 0, 0, 2, 0, 0, 0, b'h', b'i']);
        let out = Decoder::default().push(&bytes);
        assert_eq!((out[0].channel, out[0].kind, out[0].payload.as_slice()), (7, 0, &b"hi"[..]));
    }

    #[test]
    fn split_across_pushes() {
        let bytes = encode(&Frame { channel: 1, kind: KIND_DATA, payload: vec![9; 300] });
        let mut d = Decoder::default();
        assert!(d.push(&bytes[..5]).is_empty());
        assert!(d.push(&bytes[5..200]).is_empty());
        assert_eq!(d.push(&bytes[200..])[0].payload.len(), 300);
    }

    #[test]
    fn two_frames_one_push_and_unknown_kind() {
        let mut b = encode(&Frame { channel: 1, kind: 250, payload: vec![] });
        b.extend(encode(&Frame { channel: 1, kind: KIND_CLOSE, payload: vec![] }));
        let out = Decoder::default().push(&b);
        assert_eq!(out.iter().map(|f| f.kind).collect::<Vec<_>>(), [250, KIND_CLOSE]);
    }

    #[test]
    fn resize_is_cols_then_rows() {
        assert_eq!(resize_payload(80, 24), [80, 0, 24, 0]);
    }
}
