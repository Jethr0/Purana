// SPDX-License-Identifier: AGPL-3.0-or-later
//! ULIDs: shape, monotonic order within one millisecond, time prefix and validation.

use core_ports::CoreError;
use core_ports::memory::TestPlatform;
use purana_core::ids::ulid::{UlidFactory, is_ulid};

const ALPHABET: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn platform() -> TestPlatform {
    TestPlatform::new(1, 1_762_400_000_000)
}

// TS: packages/core/test/ulid.test.ts "ulid is 26 Crockford chars"
#[test]
fn is_26_crockford_chars() {
    let p = platform();
    let mut f = UlidFactory::new();
    let id = f.next(&p).unwrap_or_default();
    assert_eq!(id.len(), 26, "{id}");
    assert!(id.chars().all(|c| ALPHABET.contains(c)), "{id}");
}

// TS: packages/core/test/ulid.test.ts "ulid is strictly increasing within one millisecond"
#[test]
fn is_strictly_increasing_within_one_millisecond() {
    let p = platform();
    let mut f = UlidFactory::new();
    let ids: Vec<String> = (0..1000).map(|_| f.next(&p).unwrap_or_default()).collect();
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(sorted, ids);
    let mut unique = ids.clone();
    unique.dedup();
    assert_eq!(unique.len(), 1000);
}

// TS: packages/core/test/ulid.test.ts "ulid encodes time in the first 10 chars"
#[test]
fn encodes_time_in_the_first_10_chars() {
    let p = platform();
    let mut f = UlidFactory::new();
    let a = f.next(&p).unwrap_or_default();
    p.advance(1);
    let b = f.next(&p).unwrap_or_default();
    assert!(b[..10] > a[..10], "{a} {b}");
}

// TS: packages/core/test/ulid.test.ts "ulid isUlid accepts valid and rejects lowercase and I/L/O/U"
#[test]
fn is_ulid_accepts_valid_and_rejects_lowercase_and_ilou() {
    let p = platform();
    let mut f = UlidFactory::new();
    assert!(is_ulid(&f.next(&p).unwrap_or_default()));
    assert!(!is_ulid("01jc9x4zq6m5b8t2r7w3n0kdya"));
    assert!(!is_ulid("01JC9X4ZQ6M5B8T2R7W3N0KDYU"));
    assert!(!is_ulid("01JC9X4ZQ6M5B8T2R7W3N0KDY"));
}

#[test]
fn is_ulid_enforces_the_128_bit_limit_and_length() {
    assert!(is_ulid("7ZZZZZZZZZZZZZZZZZZZZZZZZZ"));
    assert!(!is_ulid("80000000000000000000000000"));
    assert!(!is_ulid("01JC9X4ZQ6M5B8T2R7W3N0KDYAA"));
    assert!(!is_ulid(""));
    // A non-ASCII character that is one char but several bytes must not pass by length.
    assert!(!is_ulid("01JC9X4ZQ6M5B8T2R7W3N0KD\u{e9}"));
}

#[test]
fn matches_the_typescript_encoding_for_a_known_time() {
    // 1_762_400_000_000 ms, first ten characters, computed by encodeTime.
    let p = platform();
    let mut f = UlidFactory::new();
    let id = f.next(&p).unwrap_or_default();
    let mut n: u64 = 1_762_400_000_000;
    let mut want = Vec::new();
    for _ in 0..10 {
        want.push(ALPHABET.as_bytes()[(n % 32) as usize]);
        n /= 32;
    }
    want.reverse();
    assert_eq!(&id[..10], String::from_utf8(want).unwrap_or_default());
}

#[test]
fn a_clock_that_goes_backwards_keeps_ids_increasing() {
    let p = platform();
    let mut f = UlidFactory::new();
    let a = f.next(&p).unwrap_or_default();
    p.advance(-5000);
    let b = f.next(&p).unwrap_or_default();
    assert!(b > a, "{a} {b}");
}

#[test]
fn random_overflow_within_one_millisecond_is_an_io_error() {
    /// Random bytes are all 0xFF, so the second id in the same millisecond overflows.
    struct Ones(TestPlatform);
    impl core_ports::Platform for Ones {
        fn sha256(&self, data: &[u8]) -> String {
            self.0.sha256(data)
        }
        fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> String {
            self.0.hmac_sha256(key, data)
        }
        fn random_bytes(&self, n: usize) -> Result<Vec<u8>, CoreError> {
            Ok(vec![255; n])
        }
        fn now_ms(&self) -> i64 {
            self.0.now_ms()
        }
    }
    let p = Ones(platform());
    let mut f = UlidFactory::new();
    assert!(f.next(&p).is_ok());
    assert!(matches!(f.next(&p), Err(CoreError::Io { .. })));
    p.0.advance(1);
    assert!(f.next(&p).is_ok());
}
