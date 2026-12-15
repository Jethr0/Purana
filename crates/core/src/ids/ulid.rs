// SPDX-License-Identifier: AGPL-3.0-or-later
//! ULID generation and validation. A direct port of `packages/core/src/ids/ulid.ts`, so the
//! monotonic rule and the validity check match exactly.

use core_ports::{CoreError, Platform};

/// Crockford base32.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// True for a 26-character Crockford ULID whose first character is `0` to `7` (the 128-bit limit).
pub fn is_ulid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 26
        && b[0] <= b'7'
        && b.iter()
            .all(|c| matches!(c, b'0'..=b'9' | b'A'..=b'H' | b'J' | b'K' | b'M' | b'N' | b'P'..=b'T' | b'V'..=b'Z'))
}

fn encode_time(ms: u64) -> String {
    let mut out = [0u8; 10];
    let mut n = ms;
    for slot in out.iter_mut().rev() {
        *slot = ALPHABET[(n % 32) as usize];
        n /= 32;
    }
    out.iter().map(|&c| char::from(c)).collect()
}

/// 80 bits as 16 base32 characters, most significant first.
fn encode_random(bytes: &[u8; 10]) -> String {
    let mut out = String::with_capacity(16);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for &b in bytes {
        acc = (acc << 8) | u32::from(b);
        bits += 8;
        while bits >= 5 {
            out.push(char::from(ALPHABET[((acc >> (bits - 5)) & 31) as usize]));
            bits -= 5;
        }
        acc &= (1 << bits) - 1;
    }
    out
}

/// Monotonic ULID factory: within one millisecond the 80-bit random part is incremented.
#[derive(Debug)]
pub struct UlidFactory {
    last_time: i64,
    last_random: [u8; 10],
}

impl Default for UlidFactory {
    fn default() -> Self {
        Self::new()
    }
}

impl UlidFactory {
    pub fn new() -> Self {
        Self {
            last_time: -1,
            last_random: [0; 10],
        }
    }

    /// The next ULID. The clock never goes backwards here. When the random part overflows within
    /// one millisecond the result is `CoreError::Io`.
    pub fn next(&mut self, platform: &impl Platform) -> Result<String, CoreError> {
        // A negative clock reading is not supported (it is unreachable with real clocks); it is
        // clamped to the last time, which starts at -1.
        let now = platform.now_ms().max(self.last_time);
        if now == self.last_time {
            let mut i = 9;
            loop {
                if self.last_random[i] == 255 {
                    self.last_random[i] = 0;
                    if i == 0 {
                        // Same as the TypeScript: the bytes stay zeroed, so the next call in this
                        // millisecond restarts low. Intentional parity.
                        return Err(CoreError::Io {
                            detail: "ULID random part overflow within one millisecond".to_string(),
                        });
                    }
                    i -= 1;
                } else {
                    self.last_random[i] += 1;
                    break;
                }
            }
        } else {
            let bytes = platform.random_bytes(10)?;
            let random: [u8; 10] = bytes.try_into().map_err(|_| CoreError::Io {
                detail: "the platform returned the wrong number of random bytes".to_string(),
            })?;
            self.last_time = now;
            self.last_random = random;
        }
        let time = u64::try_from(self.last_time).unwrap_or(0);
        Ok(encode_time(time) + &encode_random(&self.last_random))
    }
}
