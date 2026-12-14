use serde_json::Value;

pub fn num_u64(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        return Some(n);
    }
    if let Some(n) = value.as_i64() {
        if n >= 0 {
            return Some(n as u64);
        }
    }
    if let Some(n) = value.as_f64() {
        if n >= 0.0 && n < (u64::MAX as f64) {
            return Some(n as u64);
        }
    }
    None
}

pub fn timestamp_ms(value: &Value) -> Option<i64> {
    if let Some(text) = value.as_str() {
        return parse_iso(text);
    }
    let n = value
        .as_i64()
        .or_else(|| value.as_u64().map(|n| n as i64))?;
    if n.abs() > 10_000_000_000_000 {
        Some(n / 1000)
    } else if n.abs() > 10_000_000_000 {
        Some(n)
    } else {
        Some(n.saturating_mul(1000))
    }
}

pub fn parse_iso(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.len() < 19 {
        return None;
    }
    let (base, offset_min) = split_offset(text)?;
    let year: i64 = base.get(0..4)?.parse().ok()?;
    let month: i64 = base.get(5..7)?.parse().ok()?;
    let day: i64 = base.get(8..10)?.parse().ok()?;
    let hour: i64 = base.get(11..13)?.parse().ok()?;
    let min: i64 = base.get(14..16)?.parse().ok()?;
    let sec: i64 = base.get(17..19)?.parse().ok()?;
    if base.as_bytes().get(4) != Some(&b'-')
        || base.as_bytes().get(7) != Some(&b'-')
        || base.as_bytes().get(10) != Some(&b'T')
        || base.as_bytes().get(13) != Some(&b':')
        || base.as_bytes().get(16) != Some(&b':')
    {
        return None;
    }
    let millis = if base.len() > 19 && base.as_bytes().get(19) == Some(&b'.') {
        let digits: String = base[20..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if digits.is_empty() {
            0
        } else {
            let mut padded = digits;
            while padded.len() < 3 {
                padded.push('0');
            }
            padded.truncate(3);
            padded.parse::<i64>().unwrap_or(0)
        }
    } else {
        0
    };
    let utc = unix_ms(year, month, day, hour, min, sec, millis)?;
    Some(utc - offset_min * 60_000)
}

fn split_offset(text: &str) -> Option<(&str, i64)> {
    if let Some(base) = text.strip_suffix('Z') {
        return Some((base, 0));
    }
    let bytes = text.as_bytes();
    if bytes.len() >= 6 {
        let sign_at = bytes.len() - 6;
        if bytes[sign_at] == b'+' || bytes[sign_at] == b'-' {
            let sign: i64 = if bytes[sign_at] == b'+' { 1 } else { -1 };
            let hh: i64 = text.get(sign_at + 1..sign_at + 3)?.parse().ok()?;
            let mm: i64 = text.get(sign_at + 4..sign_at + 6)?.parse().ok()?;
            if bytes.get(sign_at + 3) != Some(&b':') {
                return None;
            }
            return Some((&text[..sign_at], sign * (hh * 60 + mm)));
        }
    }
    Some((text, 0))
}

fn unix_ms(
    year: i64,
    month: i64,
    day: i64,
    hour: i64,
    min: i64,
    sec: i64,
    millis: i64,
) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days * 86_400_000 + hour * 3_600_000 + min * 60_000 + sec * 1_000 + millis)
}

pub fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if let Some(pair) = bytes.get(index + 1..index + 3) {
                if pair.iter().all(u8::is_ascii_hexdigit) {
                    if let Ok(text) = std::str::from_utf8(pair) {
                        if let Ok(value) = u8::from_str_radix(text, 16) {
                            out.push(value);
                            index += 3;
                            continue;
                        }
                    }
                }
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
