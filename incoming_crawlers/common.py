import random
import time
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

PROXIES = [
    # "http://proxy1:8080",
    # "http://proxy2:8080",
]

def get_random_proxy():
    return random.choice(PROXIES) if PROXIES else None


class AntiBlock:
    """공통 요청 헤더와 요청 간격을 제공한다."""

    USER_AGENTS = [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    ]

    @staticmethod
    def get_headers(referer: str = ""):
        headers = {
            "User-Agent": random.choice(AntiBlock.USER_AGENTS),
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
            "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.7,en;q=0.6",
            "Cache-Control": "no-cache",
        }
        if referer:
            headers["Referer"] = referer
        return headers

    @staticmethod
    def human_delay(min_seconds: float = 1.0, max_seconds: float = 2.0):
        time.sleep(random.uniform(min_seconds, max_seconds))


def create_session():
    session = requests.Session()
    retry = Retry(
        total=2,
        connect=2,
        read=1,
        status=1,
        backoff_factor=0.7,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=("GET",),
        respect_retry_after_header=True,
    )
    session.mount("https://", HTTPAdapter(max_retries=retry))
    session.mount("http://", HTTPAdapter(max_retries=retry))
    session.headers.update(AntiBlock.get_headers())

    # 프록시를 설정한 경우 세션마다 하나를 고정한다. 요청마다 IP를 바꾸지 않아
    # 세션 쿠키와 출구 IP가 불일치하는 문제를 피한다.
    proxy = get_random_proxy()
    if proxy:
        session.proxies.update({"http": proxy, "https": proxy})
    return session
