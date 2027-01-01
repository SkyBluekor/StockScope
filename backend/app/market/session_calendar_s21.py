"""S21 conservative stock-market calendar evidence for local EOD observation.

Only specifically confirmed KRX closure dates are enumerated. Other weekdays
are UNKNOWN without an actual complete KRX EOD snapshot; a missing price is
not proof of either a holiday or a market session.

Sources:
- KRX holiday rules: https://global.krx.co.kr/contents/GLB/06/0602/0602010201/GLB0602010201T1.jsp
- KRX mock trading-system notice dated 2026-09-29 for real KRX October
  closures: https://trn.krx.co.kr/index.jsp
  (2026-10-05, 2026-10-09).
2026-12-07 expansion: explicit historical weekday closures covering the
2025-12-11..2026-12-04 observed research window. Cross-check KRX stock-market
closure rules and Korean holiday dates, the KRX annual calendar as transcribed
by KWatch (2026-09-05), and dated KRX announcement reporting for year-end and
election/Constitution Day. The exchange annual table is dynamic; do not claim
direct retrieval of its year-filtered rows from that page.
Unknown weekdays remain unknown; no inference from empty market markers.
Future years and extraordinary closings are not automatically certified.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Iterable

CALENDAR_VERSION = "KRX_CASH_EOD_VERIFIED_CLOSURES_2026_12_V3"
RULES_SOURCE = "https://global.krx.co.kr/contents/GLB/06/0602/0602010201/GLB0602010201T1.jsp"
NOTICE_SOURCE = "https://trn.krx.co.kr/index.jsp"
KASI_2025 = "https://astro.kasi.re.kr/kor/life/post/calendarData?search_year=2025"
KASI_2026 = "https://astro.kasi.re.kr/kor/life/post/calendarData?search_year=2026"
# KRX annual calendar reference and corroborating dated transcription.
# KOSPI rules: https://regulation.krx.co.kr/contents/RGL/03/03010100/RGL03010100T1.jsp
# KOSDAQ rules: https://regulation.krx.co.kr/contents/RGL/03/03020401/RGL03020401.jsp
# Calendar: https://open.krx.co.kr/contents/MKD/01/0110/01100305/MKD01100305.jsp
ANNUAL_TRANSCRIPTION = "https://kwatch.kr/blog/korea-stock-market-holidays-2026"
YEAR_END_NOTICE_REPORT = "https://www.yna.co.kr/view/AKR20251218057300008"
SPECIAL_NOTICE_REPORT = "https://www.yna.co.kr/amp/view/AKR20260520064200008"

YEAR_END_2026 = "https://kind.krx.co.kr/external/2026/12/17/000119/20261216003059/99303.htm"
CHRISTMAS_2026 = "https://bbn.kiwoom.com/rfCC1811#page=7"

_CONFIRMED_CLOSURES: dict[date, tuple[str, str]] = {
    date(2025, 12, 25): ("성탄절", KASI_2025),
    date(2025, 12, 31): ("연말 휴장", YEAR_END_NOTICE_REPORT),
    date(2026, 1, 1): ("신정", KASI_2026),
    date(2026, 2, 16): ("설 연휴", KASI_2026),
    date(2026, 2, 17): ("설날", KASI_2026),
    date(2026, 2, 18): ("설 연휴", KASI_2026),
    date(2026, 3, 2): ("삼일절 대체휴일", KASI_2026),
    date(2026, 5, 1): ("근로자의 날", ANNUAL_TRANSCRIPTION),
    date(2026, 5, 5): ("어린이날", KASI_2026),
    date(2026, 5, 25): ("부처님오신날 대체휴일", KASI_2026),
    date(2026, 6, 3): ("전국동시지방선거", SPECIAL_NOTICE_REPORT),
    date(2026, 7, 17): ("제헌절", SPECIAL_NOTICE_REPORT),
    date(2026, 8, 17): ("광복절 대체휴일", KASI_2026),
    date(2026, 9, 24): ("추석 연휴", KASI_2026),
    date(2026, 9, 25): ("추석", KASI_2026),
    date(2026, 10, 5): ("개천절 대체휴일", NOTICE_SOURCE),
    date(2026, 10, 9): ("한글날", NOTICE_SOURCE),
    date(2026, 12, 25): ("성탄절", CHRISTMAS_2026),
    date(2026, 12, 31): ("연말 휴장", YEAR_END_2026),
    date(2027, 1, 1): ("신정", YEAR_END_2026),
}


def closure_evidence(day: date) -> dict[str, str] | None:
    """Return independently sourced closed status, not a guess from empty KRX."""
    if day.weekday() >= 5:
        return {
            "status": "CLOSED_VERIFIED", "reason": "WEEKEND",
            "source": RULES_SOURCE, "calendar_version": CALENDAR_VERSION,
        }
    evidence = _CONFIRMED_CLOSURES.get(day)
    if evidence is None:
        return None
    reason, url = evidence
    return {
        "status": "CLOSED_VERIFIED", "reason": reason,
        "source": url, "calendar_version": CALENDAR_VERSION,
    }


def unresolved_weekdays(
    signal: date, through: date, confirmed_eod_days: Iterable[date],
) -> list[str]:
    """Dates without verified closure OR a present EOD day.

    These dates might be a holiday or a missing market bar. The result is a
    reason to withhold completion, *not* proof that a trading day occurred.
    """
    complete = set(confirmed_eod_days)
    pending: list[str] = []
    day = signal + timedelta(days=1)
    while day <= through:
        if day not in complete and closure_evidence(day) is None:
            pending.append(day.isoformat())
        day += timedelta(days=1)
    return pending
