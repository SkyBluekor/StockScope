from io import BytesIO
from zipfile import ZipFile

from app.market.current_themes import parse_themes


def test_theme_master_parses_bytes_and_multiple_memberships():
    def record(title, code):
        return b"010" + title.encode("cp949").ljust(40) + code + b"   \r\n"
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        archive.writestr("theme_code.mst", record("검증주제", b"000001") * 2 +
                         record("ABC", b"000001") + record("2021 신규 상장주", b"000002") +
                         record("거절", b"12345X"))
    assert parse_themes(buf.getvalue()) == {"000001": ["ABC", "검증주제"]}
