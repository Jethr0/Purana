// SPDX-License-Identifier: AGPL-3.0-or-later
//! Time text: `Date.prototype.toISOString()` for an integer millisecond timestamp (spec D-16 item 8).

use core_ports::CoreError;

/// The largest magnitude a JavaScript `Date` holds, in milliseconds.
const MAX_DATE_MS: i64 = 8_640_000_000_000_000;

/// Days since 1970-01-01 as a proleptic Gregorian (year, month, day).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// `new Date(ms).toISOString()`: `YYYY-MM-DDTHH:mm:ss.sssZ` in UTC, years outside 0 to 9999 as
/// `+YYYYYY` or `-YYYYYY`. JavaScript throws beyond +-8.64e15 ms, so this returns `CoreError::Io`.
pub fn iso_string(ms: i64) -> Result<String, CoreError> {
    if !(-MAX_DATE_MS..=MAX_DATE_MS).contains(&ms) {
        return Err(CoreError::Io {
            detail: format!("time value out of range: {ms}"),
        });
    }
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let year_text = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else if year < 0 {
        format!("-{:06}", -year)
    } else {
        format!("+{year:06}")
    };
    Ok(format!(
        "{year_text}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        sod / 3600,
        sod % 3600 / 60,
        sod % 60
    ))
}
