// SPDX-License-Identifier: AGPL-3.0-or-later
use crate::platform::{hmac_sha256_hex, sha256_hex};
use crate::{CoreError, Platform};
use std::sync::Mutex;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicI64, Ordering};

/// A deterministic `Platform`: random bytes from mulberry32 (as `testPlatform` in the TypeScript core)
/// and a clock that moves only when told to.
pub struct TestPlatform {
    state: Mutex<u32>,
    now: AtomicI64,
}

impl TestPlatform {
    pub fn new(seed: u32, now_ms: i64) -> Self {
        Self {
            state: Mutex::new(seed),
            now: AtomicI64::new(now_ms),
        }
    }

    pub fn advance(&self, ms: i64) {
        self.now.fetch_add(ms, Ordering::SeqCst);
    }

    fn next(&self) -> u32 {
        let mut s = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        *s = s.wrapping_add(0x6d2b_79f5);
        let mut t = *s;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }
}

impl Platform for TestPlatform {
    fn sha256(&self, data: &[u8]) -> String {
        sha256_hex(data)
    }

    fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> String {
        hmac_sha256_hex(key, data)
    }

    fn random_bytes(&self, n: usize) -> Result<Vec<u8>, CoreError> {
        Ok((0..n).map(|_| self.next().to_le_bytes()[0]).collect())
    }

    fn now_ms(&self) -> i64 {
        self.now.load(Ordering::SeqCst)
    }
}
