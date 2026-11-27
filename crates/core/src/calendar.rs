use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, NaiveTime, Utc, Weekday};

use crate::models::SessionPhase;

/// Asia/Shanghai (+08:00)
pub fn shanghai_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("valid +08:00 offset")
}

pub fn shanghai_now(now_utc: DateTime<Utc>) -> DateTime<FixedOffset> {
    now_utc.with_timezone(&shanghai_offset())
}

/// Embedded A-share statutory holidays (2025 - 2027)
pub fn is_china_holiday(date: NaiveDate) -> bool {
    let ranges: &[((i32, u32, u32), (i32, u32, u32))] = &[
        // 2025
        ((2025, 1, 1), (2025, 1, 1)),
        ((2025, 1, 28), (2025, 2, 4)),
        ((2025, 4, 4), (2025, 4, 6)),
        ((2025, 5, 1), (2025, 5, 5)),
        ((2025, 5, 31), (2025, 6, 2)),
        ((2025, 10, 1), (2025, 10, 8)),
        // 2026
        ((2026, 1, 1), (2026, 1, 3)),
        ((2026, 2, 16), (2026, 2, 23)),
        ((2026, 4, 4), (2026, 4, 6)),
        ((2026, 5, 1), (2026, 5, 5)),
        ((2026, 6, 19), (2026, 6, 21)),
        ((2026, 9, 25), (2026, 9, 27)),
        ((2026, 10, 1), (2026, 10, 7)),
        // 2027
        ((2027, 1, 1), (2027, 1, 3)),
        ((2027, 2, 5), (2027, 2, 11)),
        ((2027, 4, 4), (2027, 4, 6)),
        ((2027, 5, 1), (2027, 5, 5)),
        ((2027, 6, 9), (2027, 6, 11)),
        ((2027, 9, 15), (2027, 9, 17)),
        ((2027, 10, 1), (2027, 10, 7)),
    ];

    for ((sy, sm, sd), (ey, em, ed)) in ranges {
        if let (Some(start), Some(end)) = (
            NaiveDate::from_ymd_opt(*sy, *sm, *sd),
            NaiveDate::from_ymd_opt(*ey, *em, *ed),
        ) {
            if date >= start && date <= end {
                return true;
            }
        }
    }
    false
}

pub fn evaluate_session(now_utc: DateTime<Utc>) -> (SessionPhase, &'static str, bool) {
    let local = shanghai_now(now_utc);
    let date = local.date_naive();
    let wd = date.weekday();
    if wd == Weekday::Sat || wd == Weekday::Sun || is_china_holiday(date) {
        return (SessionPhase::Holiday, "休市（非交易日）", false);
    }

    let t = local.time();
    let call_start = NaiveTime::from_hms_opt(9, 15, 0).unwrap();
    let call_end = NaiveTime::from_hms_opt(9, 25, 0).unwrap();
    let am_start = NaiveTime::from_hms_opt(9, 30, 0).unwrap();
    let am_end = NaiveTime::from_hms_opt(11, 30, 0).unwrap();
    let pm_start = NaiveTime::from_hms_opt(13, 0, 0).unwrap();
    let pm_end = NaiveTime::from_hms_opt(15, 0, 0).unwrap();

    if t < call_start {
        (SessionPhase::PreMarket, "盘前待开", false)
    } else if t <= call_end {
        (SessionPhase::CallAuction, "集合竞价", true)
    } else if t < am_start {
        (SessionPhase::CallAuction, "待连续竞价", true)
    } else if t <= am_end {
        (SessionPhase::Morning, "早盘交易中", true)
    } else if t < pm_start {
        (SessionPhase::LunchBreak, "午间休市", false)
    } else if t <= pm_end {
        (SessionPhase::Afternoon, "午盘交易中", true)
    } else {
        (SessionPhase::Closed, "已收盘", false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn test_trading_sessions() {
        let offset = shanghai_offset();
        // Friday 2026-11-27 10:15:00 +08:00 -> Morning
        let dt_am = offset.with_ymd_and_hms(2026, 11, 27, 10, 15, 0).unwrap().with_timezone(&Utc);
        let (phase, _, trading) = evaluate_session(dt_am);
        assert_eq!(phase, SessionPhase::Morning);
        assert!(trading);

        // Friday 2026-11-27 12:15:00 +08:00 -> LunchBreak
        let dt_lunch = offset.with_ymd_and_hms(2026, 11, 27, 12, 15, 0).unwrap().with_timezone(&Utc);
        let (phase_l, _, trading_l) = evaluate_session(dt_lunch);
        assert_eq!(phase_l, SessionPhase::LunchBreak);
        assert!(!trading_l);

        // National Day 2026-10-02 10:00:00 +08:00 -> Holiday
        let dt_hol = offset.with_ymd_and_hms(2026, 10, 2, 10, 0, 0).unwrap().with_timezone(&Utc);
        let (phase_h, _, trading_h) = evaluate_session(dt_hol);
        assert_eq!(phase_h, SessionPhase::Holiday);
        assert!(!trading_h);
    }
}
