// SPDX-License-Identifier: AGPL-3.0-or-later
//! `OsPlatform`: the real `Platform`. `core-ports` is not `purana-core`, so the clock is allowed here.

use crate::{CoreError, Platform};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, Default)]
pub struct OsPlatform;

pub(crate) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(char::from(DIGITS[usize::from(b >> 4)]));
        out.push(char::from(DIGITS[usize::from(b & 0x0f)]));
    }
    out
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

pub(crate) fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    // HMAC accepts keys of any length, so `new_from_slice` cannot fail.
    match Hmac::<Sha256>::new_from_slice(key) {
        Ok(mut mac) => {
            mac.update(data);
            hex(&mac.finalize().into_bytes())
        }
        Err(_) => String::new(),
    }
}

impl Platform for OsPlatform {
    fn sha256(&self, data: &[u8]) -> String {
        sha256_hex(data)
    }

    fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> String {
        hmac_sha256_hex(key, data)
    }

    fn random_bytes(&self, n: usize) -> Result<Vec<u8>, CoreError> {
        let mut buf = vec![0u8; n];
        getrandom::fill(&mut buf).map_err(|_| CoreError::Io {
            detail: "the system random generator failed".into(),
        })?;
        Ok(buf)
    }

    fn now_ms(&self) -> i64 {
        match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(d) => i64::try_from(d.as_millis()).unwrap_or(i64::MAX),
            // Before 1970: negative milliseconds.
            Err(e) => i64::try_from(e.duration().as_millis()).map_or(i64::MIN, |ms| -ms),
        }
    }
}
