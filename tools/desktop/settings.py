"""Local, write-only credential editor. No API endpoint or browser storage."""
import io
import os
import re
import tempfile
from pathlib import Path

from dotenv.parser import parse_stream

ROOT = Path(__file__).resolve().parents[2]
ENV = ROOT / ".env"
FIELDS = {
    "KIS_ENV": "한국투자 계좌 구분",
    "KIS_APP_KEY": "한국투자 App Key",
    "KIS_APP_SECRET": "한국투자 App Secret",
    "KIS_ACCOUNT_NO": "계좌번호 앞 8자리",
    "KIS_ACCOUNT_PRODUCT_CODE": "상품 코드 2자리",
    "KRX_API_KEY": "한국거래소 KRX",
    "DART_API_KEY": "전자공시 DART",
    "FRED_API_KEY": "경제지표 FRED",
    "JEV_API_KEY": "Jev AI",
}


class SettingsError(Exception):
    pass


def contents(path):
    if path.is_symlink():
        raise SettingsError("연결된 .env 파일은 직접 관리해 주세요.")
    return path.read_bytes() if path.exists() else b""


def parse(raw):
    return list(parse_stream(io.StringIO(raw.decode("utf-8-sig"))))


def status(path=ENV):
    # Only presence and account mode are returned, never a key or account number.
    values = {(b.key or "").upper(): b.value or "" for b in parse(contents(path))}
    def present(key):
        value = values.get(key, "").strip()
        return bool(value) and not value.startswith(("# ", "#\t")) and value != "#"
    return {k: (values.get(k, "real") if k == "KIS_ENV" else present(k)) for k in FIELDS}


def save(changes, path=ENV):
    if not changes:
        return
    for k, v in changes.items():
        if k not in FIELDS or not isinstance(v, str):
            raise SettingsError("잘못된 설정입니다.")
        if k in os.environ:
            raise SettingsError(FIELDS[k] + " 항목은 Windows 환경 변수에 지정되어 있어요.")
        if v == "":
            continue
        if (not re.fullmatch(r"[!-~]+", v) or "${" in v or
                k == "KIS_ENV" and v not in ("real", "virtual") or
                k == "KIS_ACCOUNT_NO" and not re.fullmatch("[0-9]{8}", v) or
                k == "KIS_ACCOUNT_PRODUCT_CODE" and not re.fullmatch("[0-9]{2}", v)):
            raise SettingsError(FIELDS[k] + " 입력값을 확인해 주세요.")
    original = contents(path)
    newline = "\r\n" if b"\r\n" in original else "\n"
    lines, seen = [], set()
    for b in parse(original):
        if b.error:
            raise SettingsError(".env 형식을 확인해 주세요. 저장하지 않았어요.")
        key = (b.key or "").upper()
        if key not in changes:
            lines.append(b.original.string)
            continue
        if key in seen:
            raise SettingsError(key + " 중복 항목을 먼저 정리해 주세요.")
        seen.add(key)
        # Replace the complete binding. Never carry over fragments of the old secret.
        text = b.original.string
        prefix = re.match(r"\s*", text).group()
        lines.append(prefix + assignment(key, changes[key]) + text[len(text.rstrip("\r\n")):])
    text = "".join(lines)
    for key in changes:
        if key not in seen:
            if text and not text.endswith(("\n", "\r")):
                text += newline
            text += assignment(key, changes[key]) + newline
    raw = text.encode("utf-8")
    result = {(b.key or "").upper(): b.value for b in parse(raw)}
    if any(result.get(k) != v for k, v in changes.items()):
        raise SettingsError("설정 확인 실패로 기존 파일을 유지했어요.")
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".env.", delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        if contents(path) != original:
            raise SettingsError(".env가 외부에서 변경됐어요. 다시 열어 주세요.")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def assignment(key, value):
    return key + "='" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def configured(path=ENV):
    """Only enabled credential fields count. The setup template has non-key defaults."""
    state = status(path)
    providers = ("KRX_API_KEY", "DART_API_KEY", "FRED_API_KEY", "JEV_API_KEY")
    return any(state[k] for k in providers) or (state["KIS_APP_KEY"] and state["KIS_APP_SECRET"])
