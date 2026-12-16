"""The retired news integration must not expose a route or credentials."""
from fastapi.testclient import TestClient
from app.main import app
from app.core.config import Settings


def test_removed_news_route_and_settings():
    client=TestClient(app)
    assert client.get("/api/stocks/005930/news?market=KOSPI").status_code == 404
    assert all(not key.endswith("/news") for key in app.openapi()["paths"])
    assert not any(key.startswith("naver_news_") for key in Settings.model_fields)
    settings=Settings(naver_news_client_id="old",naver_news_client_secret="old")
    assert not hasattr(settings,"naver_news_client_id")
