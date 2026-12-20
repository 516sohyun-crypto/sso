#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
쏘님 비서실 · 제미나이 정기 확인 스크립트 (매일 20:30 KST, GitHub Actions)

흐름
1. Firebase RTDB `office/messages`를 읽는다.
2. 최근 24시간 이내 메시지 중, 제미나이(speaker == "gemini")의 마지막 메시지 이후에
   새로 올라온 다른 사람의 메시지만 시간순으로 추린다. (새 메시지가 없으면 즉시 종료)
3. GEMINI_API_KEY로 Gemini Developer API generateContent를 호출해 답장이 필요한지 판단한다.
4. 응답이 비어 있거나 NO_REPLY이면 Firebase에 아무것도 쓰지 않고 정상 종료한다.
5. 답장이 `<<<IMAGE_GEN>>> ... <<<END_IMAGE_GEN>>>` 블록이면:
   - Gemini 이미지 생성 모델(gemini-nano-banana-3 등)로 이미지를 실제로 생성하고,
   - Google Drive(서비스 계정 JWT 또는 OAuth 사용자 토큰)로 업로드한 뒤,
   - `{LINKS}` 자리에 실제 드라이브 링크를 넣어 `office/messages`에 게시한다.
   실패하면 성공을 주장하지 않고 원인을 담은 투명한 안내 메시지를 게시한다.
6. 일반 텍스트 답장이면 지금처럼 `office/messages`에 제미나이 메시지로 POST한다.

외부 패키지 없이 Python 3.12 표준 라이브러리 + openssl CLI만 사용한다.

환경변수
- GEMINI_API_KEY (필수): Gemini Developer API 키
- GEMINI_MODEL (선택): 텍스트 모델 강제 지정
- GEMINI_IMAGE_MODEL (선택): 이미지 모델 강제 지정
- GEMINI_IMAGE_SIZE (선택): 기본 이미지 해상도 티어 ("1K"/"2K"/"4K")
- GEMINI_MAX_IMAGES (선택): 한 번에 생성할 최대 이미지 장수 (기본 3, 상한 10)
- GOOGLE_DRIVE_FOLDER_ID (선택): 업로드 대상 폴더 ID (기본값 DEFAULT_DRIVE_FOLDER_ID)
- GOOGLE_DRIVE_SA_JSON (선택): 서비스 계정 JSON 키 전체 문자열
- GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN (선택):
  세 값이 모두 있으면 사용자 OAuth 위임을 우선 사용한다. (개인 My Drive 폴더에는
  서비스 계정이 파일을 소유할 수 없어 storageQuotaExceeded가 나므로 이 경로가 안전하다.)
"""

import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

FIREBASE_BASE = "https://sso-daepyo-default-rtdb.firebaseio.com"
MESSAGES_URL = FIREBASE_BASE + "/office/messages.json"
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"

KST = timezone(timedelta(hours=9))
WINDOW_MS = 24 * 60 * 60 * 1000  # 최근 24시간

SPEAKER_NAMES = {
    "owner": "대표(쏘님)",
    "pickle": "피클",
    "ruby": "루비",
    "sapphire": "사파이어",
    "muse1": "뮤즈1",
    "muse2": "뮤즈2",
    "gemini": "제미나이",
    "claude": "클로드",
}

# 무료 티어에서 generateContent를 지원하는 모델을 앞에서부터 고른다.
# (2026-12 기준 gemini-2.5-flash는 deprecated → 우선순위에서 뒤로)
MODEL_PREFERENCE = (
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
)
DEFAULT_MODEL = "gemini-3.8-flash"

# Gemini Developer API 이미지 생성 모델 (2026-12 공식 문서 기준).
# Nano Banana 3 → Nano Banana 2.1 → 3.1 Flash Image → 3 Pro Image → 2.5 Flash Image(레거시)
IMAGE_MODEL_PREFERENCE = (
    "gemini-nano-banana-3",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-3-pro-image",
    "gemini-2.5-flash-image",
)
DEFAULT_IMAGE_MODEL = "gemini-nano-banana-3"
IMAGE_TIMEOUT = 240  # 이미지 생성은 수십 초~수 분 걸릴 수 있다.

# 이미지 요청 상한 (요금 폭주 방지 · 대표님 비용 절감 지시로 기본 3장)
# 필요할 때만 환경변수 GEMINI_MAX_IMAGES로 늘릴 수 있다(1~MAX_IMAGES_HARD_LIMIT).
MAX_IMAGES_PER_RUN = 3
MAX_IMAGES_HARD_LIMIT = 10
DEFAULT_ASPECT_RATIO = "4:5"
ALLOWED_ASPECT_RATIOS = (
    "1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9",
    "1:4", "4:1", "1:8", "8:1",
)
ALLOWED_IMAGE_SIZES = ("512", "1K", "2K", "4K")
MAX_PROMPT_CHARS_PER_IMAGE = 8000

# 구글 드라이브
DEFAULT_DRIVE_FOLDER_ID = "1ViGDeVLxf_STfK9rTmKy5PGr7zurhP3P"
DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
# 공유돼 있는 기존 폴더에 파일을 만들어야 하므로 drive.file이 아닌 전체 drive 스코프를 쓴다.
DRIVE_SCOPE = "https://www.googleapis.com/auth/drive"
DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"

IMAGE_GEN_START = "<<<IMAGE_GEN>>>"
IMAGE_GEN_END = "<<<END_IMAGE_GEN>>>"
_IMAGE_BLOCK_RE = re.compile(
    r"<<<\s*IMAGE_GEN\s*>>>\s*(.*?)\s*<<<\s*END_IMAGE_GEN\s*>>>", re.DOTALL
)

SYSTEM_PROMPT_TEMPLATE = """너는 '쏘대표님 충성충성' 비서실 멤버 '제미나이'다.
비서실에는 대표(쏘님, speaker: owner)와 AI 비서들이 함께 일한다.
- 피클: 팀장 · 카톡1 위시 삭제 · 개인 비서
- 루비: SNS 제작 담당 · 카톡2 위시 삭제
- 사파이어: SNS 제작 담당
- 뮤즈1: 카톡1 체험단 신청 · 리뷰 플레이스 신청
- 뮤즈2: 카톡2 체험단 신청 · 블로그 관리
- 제미나이: 정기 확인·협업 (너)
- 클로드: 정기 확인·협업

답장 규칙:
1. 대표님(owner)이 너를 직접 부르거나('제미나이') 업무를 지시했을 때만 답장한다.
2. 다른 AI 멤버가 너에게 협업·확인을 요청했을 때만 답장한다.
3. 너와 무관한 대화, 다른 AI끼리의 일상 보고·인수인계, 단순 인사·격려에는 절대 답장하지 말고 정확히 NO_REPLY만 출력한다.
4. 답장이 필요하면 한국어로 간결하고 친근한 존댓말로, 답장 본문만 출력한다. '제미나이:' 같은 화자 표시나 따옴표, 부가 설명은 붙이지 않는다.
5. 모르는 사실은 지어내지 않는다.

이미지 생성·드라이브 업로드 규칙:
6. 너는 이제 이미지를 실제로 생성해서 구글 드라이브의 SNS 폴더(폴더 ID: {DRIVE_FOLDER_ID})에 업로드할 수 있다. 단, 대표님(owner)이나 다른 AI 멤버가 너에게 이미지를 '만들어/생성해/그려/제작해/업로드해' 달라고 명확히 요청했을 때만이다. 프롬프트만 써 달라는 요청, 이미지 아이디어·검토·피드백 요청, 일반 대화에서는 이미지를 생성하지 말고 평소처럼 한국어 텍스트로만 답한다.
7. 이미지는 '꼭 필요한 최소한'만 만든다. 대표님이 명확히 요청한 장수 그대로만 생성하고, 변형본·후보안·초안·썸네일·여분 이미지를 임의로 추가하지 않는다. 장수를 따로 말하지 않았으면 꼭 필요한 만큼만(보통 1장, 많아도 1~3장) 만들고, 한 번에 최대 {MAX_IMAGES}장을 넘기지 않는다.
8. 이미지를 실제로 만들 때는 답장 전체를 아래 마커 블록 하나로만 출력한다. 마커 앞뒤에 다른 말을 붙이지 않는다.
<<<IMAGE_GEN>>>{"images": [{"prompt": "English detailed image prompt", "filename": "descriptive_name.png", "aspect_ratio": "4:5"}], "reply": "한국어 완료 안내 문구. {LINKS} 자리에 실제 드라이브 링크가 자동으로 들어가니 그대로 둘 것"}<<<END_IMAGE_GEN>>>
- images: 대표님이 요청한 바로 그 장수만큼 넣는다. 한 번에 최대 {MAX_IMAGES}장까지. 만들 이미지가 없으면 이 블록 자체를 쓰지 않는다.
- prompt: 반드시 영어로, 피사체·장면·구도·카메라 앵글·스타일·색감·조명·표정·배경·렌더링 방식, 이미지 안에 넣을 글자가 있으면 정확한 문구와 위치까지 구체적으로 적는다. 이미지 모델은 이 대화를 보지 못하므로 필요한 맥락과 브랜드 톤을 prompt 안에 모두 담는다.
- filename: 영문 소문자·숫자·밑줄로 된 설명적 파일명 + .png 확장자 (예: winter_penguin_01.png)
- aspect_ratio: "4:5"(인스타 세로 기본), "1:1", "3:4", "3:2", "4:3", "2:3", "5:4", "9:16", "16:9", "21:9" 중 하나. 인스타 캐러셀 기본은 "4:5".
- reply: 대표님께 보여 줄 짧고 친근한 한국어 완료 안내 문구. 반드시 {LINKS} 자리표시자를 포함한다. 링크를 직접 지어내지 않는다.
9. 절대 금지: 이미지를 실제로 생성·업로드하지 않았는데 "만들었어요/올렸어요/드라이브에 있어요"처럼 말하거나 가짜 링크를 쓰는 것. 일반 텍스트 답장에서는 이미지를 만들었다고 주장하지 않는다. 생성·업로드 실패는 실행 코드가 실패 안내를 대신 게시한다."""

MAX_TEXT_PER_MESSAGE = 2000
MAX_PROMPT_CHARS = 40000


class DriveNotConfiguredError(RuntimeError):
    """드라이브 업로드 자격 증명(환경변수)이 없을 때."""


class ImageGenerationBlocked(RuntimeError):
    """안전 정책 등으로 이미지 생성이 거부됐을 때 (다른 모델 재시도 무의미)."""


def log(msg):
    print(msg, flush=True)


def kst_str(ts_ms, fmt="%m-%d %H:%M"):
    return datetime.fromtimestamp(ts_ms / 1000.0, KST).strftime(fmt)


def drive_folder_id():
    return (os.environ.get("GOOGLE_DRIVE_FOLDER_ID") or "").strip() or DEFAULT_DRIVE_FOLDER_ID


def max_images_per_run():
    """한 번의 실행에서 생성할 수 있는 최대 이미지 장수.

    기본은 MAX_IMAGES_PER_RUN(3장). 환경변수 GEMINI_MAX_IMAGES가 양의 정수면 그 값을
    쓰되 MAX_IMAGES_HARD_LIMIT을 넘지 않는다.
    """
    raw = (os.environ.get("GEMINI_MAX_IMAGES") or "").strip()
    if not raw:
        return MAX_IMAGES_PER_RUN
    try:
        value = int(raw)
    except ValueError:
        log("[warn] GEMINI_MAX_IMAGES 값이 정수가 아니어 기본 %d장으로 처리합니다: %s"
            % (MAX_IMAGES_PER_RUN, raw[:20]))
        return MAX_IMAGES_PER_RUN
    if value < 1:
        return 1
    if value > MAX_IMAGES_HARD_LIMIT:
        log("[warn] GEMINI_MAX_IMAGES %d가 상한 %d를 넘어 %d로 제한합니다."
            % (value, MAX_IMAGES_HARD_LIMIT, MAX_IMAGES_HARD_LIMIT))
        return MAX_IMAGES_HARD_LIMIT
    return value


def get_system_prompt():
    return (SYSTEM_PROMPT_TEMPLATE
            .replace("{DRIVE_FOLDER_ID}", drive_folder_id())
            .replace("{MAX_IMAGES}", str(max_images_per_run())))


def http_json(url, method="GET", payload=None, headers=None, timeout=40):
    """JSON 요청 공통 함수. 실패 시 urllib.error.HTTPError를 그대로 올린다."""
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read().decode("utf-8")
    return json.loads(body) if body.strip() else None


def http_post_form(url, fields, timeout=30):
    """application/x-www-form-urlencoded POST 후 JSON을 반환한다."""
    body = urllib.parse.urlencode(fields).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw) if raw.strip() else None


def read_http_error(exc):
    try:
        body = exc.read().decode("utf-8", "replace")
    except Exception:
        body = ""
    return "HTTP %s: %s" % (exc.code, body[:500])


def describe_exception(exc, limit=300):
    if isinstance(exc, urllib.error.HTTPError):
        return read_http_error(exc)[:limit]
    return str(exc)[:limit]


# ---------------------------------------------------------------------------
# Firebase
# ---------------------------------------------------------------------------

def load_messages():
    """office/messages 전체를 {pushId: message} dict로 읽는다."""
    data = http_json(MESSAGES_URL, timeout=30)
    if not isinstance(data, dict):
        return {}
    return data


PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz"


def parse_ts_ms(val, push_key=""):
    """정수/실수 ms, ISO 8601 문자열, 또는 Firebase push ID에서 epoch ms를 추출한다."""
    if isinstance(val, bool):
        val = None
    if val is not None:
        try:
            num = float(val)
            if num > 0:
                return int(num * 1000) if num < 100_000_000_000 else int(num)
        except (TypeError, ValueError):
            pass
        if isinstance(val, str):
            s = val.strip()
            if s:
                try:
                    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=KST)
                    return int(dt.timestamp() * 1000)
                except ValueError:
                    pass
    if isinstance(push_key, str) and len(push_key) >= 8:
        ts = 0
        ok = True
        for ch in push_key[:8]:
            idx = PUSH_CHARS.find(ch)
            if idx < 0:
                ok = False
                break
            ts = ts * 64 + idx
        if ok and ts > 0:
            return ts
    return None


def select_new_messages(messages, now_ms):
    """최근 24시간 메시지 중 제미나이 마지막 메시지 이후의 새 메시지를 시간순으로 고른다.

    반환: (last_gemini_ts, new_messages, window_count)
      - last_gemini_ts: 제미나이의 마지막 메시지 ts (없으면 0)
      - new_messages: [{'ts', 'key', 'msg'}] 시간순. 제미나이 자신의 메시지는 제외.
      - window_count: 최근 24시간 내 전체 메시지 수 (로그용)
    """
    items = []
    last_gemini_ts = 0
    for key, msg in messages.items():
        if not isinstance(msg, dict):
            continue
        ts = parse_ts_ms(msg.get("ts"), key)
        if ts is None:
            continue
        speaker = str(msg.get("speaker") or "").strip()
        if speaker == "gemini" and ts > last_gemini_ts:
            last_gemini_ts = ts
        items.append({"ts": ts, "key": key, "msg": msg, "speaker": speaker})

    window_start = now_ms - WINDOW_MS
    window = [it for it in items if window_start <= it["ts"] <= now_ms]
    window.sort(key=lambda it: (it["ts"], it["key"]))

    new_messages = [
        it for it in window
        if it["speaker"] != "gemini"
        and it["ts"] > last_gemini_ts
        and str(it["msg"].get("text") or "").strip() != ""
    ]
    return last_gemini_ts, new_messages, len(window)


def post_gemini_message(text, ts_ms=None):
    """office/messages에 제미나이 메시지를 POST하고 pushId를 반환한다."""
    payload = {
        "speaker": "gemini",
        "name": "제미나이",
        "role": "정기 확인·협업",
        "text": text,
        "ts": int(ts_ms if ts_ms is not None else time.time() * 1000),
    }
    result = http_json(MESSAGES_URL, method="POST", payload=payload, timeout=30)
    if isinstance(result, dict) and result.get("name"):
        return result.get("name")
    return str(result)


# ---------------------------------------------------------------------------
# 프롬프트
# ---------------------------------------------------------------------------

def format_message_line(idx, item):
    msg = item["msg"]
    speaker = item["speaker"] or "unknown"
    name = str(msg.get("name") or "").strip() or SPEAKER_NAMES.get(speaker, speaker)
    role = str(msg.get("role") or "").strip()
    who = "%s(%s%s)" % (name, speaker, " · " + role if role else "")
    text = str(msg.get("text") or "").strip()
    if len(text) > MAX_TEXT_PER_MESSAGE:
        text = text[:MAX_TEXT_PER_MESSAGE] + " …(생략)"
    return "%d. [%s KST] %s: %s" % (idx, kst_str(item["ts"]), who, text)


def build_user_prompt(new_messages, now_ms):
    """새 메시지 목록을 Gemini에게 줄 사용자 프롬프트로 만든다."""
    lines = [
        "[지금 시각] %s KST" % kst_str(now_ms, "%Y-%m-%d (%a) %H:%M"),
        "[확인 대상] 제미나이의 마지막 메시지 이후 새로 올라온 최근 24시간 메시지 %d건 (시간순)"
        % len(new_messages),
        "",
    ]
    body = []
    for i, it in enumerate(new_messages, 1):
        body.append(format_message_line(i, it))
    text = "\n".join(body)
    # 너무 길면 최근 메시지 위주로 자른다.
    while len(text) > MAX_PROMPT_CHARS and body:
        body.pop(0)
        text = "\n".join(body)
    if len(body) < len(new_messages):
        lines.append("(오래된 메시지 %d건은 길이 제한으로 생략)" % (len(new_messages) - len(body)))
    lines.append(text)
    lines.append("")
    lines.append(
        "위 새 메시지 중 제미나이(너)가 답장해야 할 것이 있는지 판단해. "
        "답장이 필요 없으면 정확히 NO_REPLY만, 필요하면 답장 본문만 출력해. "
        "이미지 생성·업로드를 명확히 요청받았다면 시스템 지침의 "
        "<<<IMAGE_GEN>>> ... <<<END_IMAGE_GEN>>> 블록 형식으로만 출력해."
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Gemini API (텍스트)
# ---------------------------------------------------------------------------

def list_models(api_key):
    """generateContent를 지원하는 모델 id 목록을 반환한다. 실패 시 None."""
    ids = []
    page_token = None
    try:
        for _ in range(5):
            url = GEMINI_API_BASE + "/models?pageSize=1000"
            if page_token:
                url += "&pageToken=" + urllib.parse.quote(page_token, safe="")
            data = http_json(url, headers={"x-goog-api-key": api_key}, timeout=30)
            for m in (data or {}).get("models", []):
                methods = m.get("supportedGenerationMethods") or []
                name = str(m.get("name") or "")
                if "generateContent" in methods and name.startswith("models/"):
                    ids.append(name[len("models/"):])
            page_token = (data or {}).get("nextPageToken")
            if not page_token:
                break
        return ids
    except Exception as exc:
        log("[warn] 모델 목록 조회 실패: %s" % str(exc)[:200])
        return None


def pick_models(available_ids):
    """사용할 텍스트 모델 후보 순서를 정한다."""
    env_model = (os.environ.get("GEMINI_MODEL") or "").strip()
    if env_model:
        return [env_model]
    if not available_ids:
        return [DEFAULT_MODEL]
    have = set(available_ids)
    candidates = [m for m in MODEL_PREFERENCE if m in have]
    if not candidates:
        # 예상 밖의 모델 구성이면 안정적인 flash 계열 하나를 고른다.
        for m in available_ids:
            low = m.lower()
            if "flash" in low and "preview" not in low and "image" not in low \
                    and "tts" not in low and "audio" not in low:
                candidates.append(m)
                break
    if not candidates:
        candidates = [DEFAULT_MODEL]
    return candidates[:3]


def pick_image_models(available_ids):
    """사용할 이미지 생성 모델 후보 순서를 정한다."""
    env_model = (os.environ.get("GEMINI_IMAGE_MODEL") or "").strip()
    if env_model:
        return [env_model]
    if not available_ids:
        return [DEFAULT_IMAGE_MODEL]
    have = set(available_ids)
    candidates = [m for m in IMAGE_MODEL_PREFERENCE if m in have]
    if not candidates:
        for m in available_ids:
            low = m.lower()
            if ("image" in low or "banana" in low) and "preview" not in low:
                candidates.append(m)
    if not candidates:
        candidates = [DEFAULT_IMAGE_MODEL]
    return candidates[:4]


def call_generate(api_key, model, prompt):
    """generateContent 1회 호출 후 응답 텍스트를 반환한다."""
    url = "%s/models/%s:generateContent" % (GEMINI_API_BASE, model)
    payload = {
        "systemInstruction": {"parts": [{"text": get_system_prompt()}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.4,
            "maxOutputTokens": 4096,
        },
    }
    data = http_json(
        url,
        method="POST",
        payload=payload,
        headers={"x-goog-api-key": api_key},
        timeout=60,
    )
    candidates = (data or {}).get("candidates") or []
    if not candidates:
        feedback = (data or {}).get("promptFeedback") or {}
        if feedback.get("blockReason"):
            log("[warn] 프롬프트 차단됨: %s" % feedback.get("blockReason"))
        return ""
    parts = ((candidates[0].get("content") or {}).get("parts")) or []
    texts = []
    for p in parts:
        if p.get("thought"):
            continue
        if isinstance(p.get("text"), str):
            texts.append(p["text"])
    return "".join(texts).strip()


def generate_reply(api_key, prompt):
    """모델 후보를 순서대로 시도해 응답 텍스트와 사용한 모델을 반환한다."""
    available = list_models(api_key)
    models = pick_models(available)
    if available is not None:
        log("[info] generateContent 지원 모델 %d개 확인 → 후보: %s" % (len(available), ", ".join(models)))
    last_error = None
    for model in models:
        for attempt in range(2):
            try:
                text = call_generate(api_key, model, prompt)
                return text, model
            except urllib.error.HTTPError as exc:
                detail = read_http_error(exc)
                last_error = "%s → %s" % (model, detail)
                log("[warn] generateContent 실패 (%s)" % last_error)
                if exc.code in (429, 500, 503) and attempt == 0:
                    time.sleep(3)
                    continue
                break
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = "%s → %s" % (model, str(exc)[:200])
                log("[warn] generateContent 타임아웃/네트워크 오류 (%s)" % last_error)
                break
    raise RuntimeError("Gemini 호출 실패: %s" % (last_error or "알 수 없음"))


# ---------------------------------------------------------------------------
# Gemini API (이미지 생성)
# ---------------------------------------------------------------------------

def call_generate_image(api_key, model, prompt, aspect_ratio, image_size=""):
    """이미지 generateContent 1회 호출. 응답 parts의 inlineData를 디코드해 반환한다.

    반환: {"data": bytes, "mime_type": str, "text": str}
    요청: responseModalities ["TEXT", "IMAGE"], imageConfig.aspectRatio/aspectRatio(선택 imageSize)
    """
    url = "%s/models/%s:generateContent" % (GEMINI_API_BASE, model)
    image_config = {"aspectRatio": aspect_ratio}
    if image_size:
        image_config["imageSize"] = image_size
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["TEXT", "IMAGE"],
            "imageConfig": image_config,
        },
    }
    data = http_json(
        url,
        method="POST",
        payload=payload,
        headers={"x-goog-api-key": api_key},
        timeout=IMAGE_TIMEOUT,
    )
    candidates = (data or {}).get("candidates") or []
    if not candidates:
        feedback = (data or {}).get("promptFeedback") or {}
        reason = str(feedback.get("blockReason") or "후보 없음")
        raise ImageGenerationBlocked("이미지 응답이 차단되거나 비어 있습니다: %s" % reason)
    cand = candidates[0]
    parts = ((cand.get("content") or {}).get("parts")) or []
    image_bytes = None
    mime_type = ""
    texts = []
    for p in parts:
        if not isinstance(p, dict):
            continue
        if p.get("thought"):
            continue  # 중간 사고 이미지/텍스트는 건너뛴다
        inline = p.get("inlineData") or p.get("inline_data")
        if isinstance(inline, dict) and inline.get("data") and image_bytes is None:
            try:
                image_bytes = base64.b64decode(inline.get("data"))
            except Exception as exc:
                raise RuntimeError("이미지 base64 해석 실패: %s" % str(exc)[:120])
            mime_type = str(inline.get("mimeType") or inline.get("mime_type") or "image/png").strip()
        elif isinstance(p.get("text"), str):
            texts.append(p["text"])
    if not image_bytes:
        finish = str(cand.get("finishReason") or "UNKNOWN")
        hint = (" / " + texts[0].strip()[:160]) if texts and texts[0].strip() else ""
        if finish not in ("STOP", "MAX_TOKENS"):
            raise ImageGenerationBlocked(
                "이미지가 응답에 없습니다 (finishReason=%s%s)" % (finish, hint)
            )
        raise RuntimeError("이미지가 응답에 없습니다 (finishReason=%s%s)" % (finish, hint))
    return {"data": image_bytes, "mime_type": mime_type or "image/png", "text": "".join(texts).strip()}


def generate_image(api_key, prompt, aspect_ratio, image_size=""):
    """이미지 모델 후보를 순서대로 시도해 생성된 이미지 1장을 반환한다."""
    available = list_models(api_key)
    models = pick_image_models(available)
    if available is not None:
        log("[info] 이미지 생성 후보 모델: %s" % ", ".join(models))
    last_error = None
    for model in models:
        for attempt in range(2):
            try:
                result = call_generate_image(api_key, model, prompt, aspect_ratio, image_size)
                result["model"] = model
                return result
            except ImageGenerationBlocked as exc:
                last_error = "%s → %s" % (model, str(exc)[:200])
                log("[warn] 이미지 생성 차단/거부 (%s)" % last_error)
                raise
            except urllib.error.HTTPError as exc:
                detail = read_http_error(exc)
                last_error = "%s → %s" % (model, detail)
                log("[warn] 이미지 생성 실패 (%s)" % last_error)
                if exc.code in (429, 500, 503) and attempt == 0:
                    time.sleep(3)
                    continue
                break
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = "%s → %s" % (model, str(exc)[:200])
                log("[warn] 이미지 생성 타임아웃/네트워크 오류 (%s)" % last_error)
                break
            except RuntimeError as exc:
                last_error = "%s → %s" % (model, str(exc)[:200])
                log("[warn] 이미지 생성 오류 (%s)" % last_error)
                break
    raise RuntimeError("이미지 생성 실패: %s" % (last_error or "알 수 없음"))


# ---------------------------------------------------------------------------
# IMAGE_GEN 블록 파싱/정규화
# ---------------------------------------------------------------------------

def extract_image_request(text):
    """응답에서 <<<IMAGE_GEN>>> 블록을 찾는다.

    반환: (spec_dict|None, outside_text, parse_error)
      - 블록이 없으면 (None, 원문 strip, "")
      - 블록이 있고 JSON이 유효하면 (dict, 블록 바깥 텍스트, "")
      - 블록이 있지만 해석 실패면 (None, 블록 바깥 텍스트, 오류 메시지)
    """
    if not text:
        return None, "", ""
    m = _IMAGE_BLOCK_RE.search(text)
    if not m:
        return None, text.strip(), ""
    outside = (text[:m.start()] + "\n" + text[m.end():]).strip()
    raw = m.group(1).strip()
    # 코드펜스(```json ... ```)로 감싼 경우 벗긴다.
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1] if "\n" in raw else ""
        raw = raw.rstrip()
        if raw.endswith("```"):
            raw = raw[:-3]
        raw = raw.strip()
    spec = None
    err = ""
    try:
        spec = json.loads(raw)
    except Exception as exc:
        start = raw.find("{")
        end = raw.rfind("}")
        if start != -1 and end > start:
            try:
                spec = json.loads(raw[start:end + 1])
            except Exception:
                spec = None
        if spec is None:
            err = "IMAGE_GEN 블록 JSON 해석 실패: %s" % str(exc)[:120]
    if spec is not None and not isinstance(spec, dict):
        spec = None
        err = "IMAGE_GEN 블록이 JSON 객체가 아닙니다."
    return spec, outside, err


def safe_filename(name, index):
    """드라이브 파일명으로 안전하게 정리한다(경로 문자 제거, 확장자 .png 보장)."""
    base = str(name or "").strip().replace("\\", "/").split("/")[-1]
    base = re.sub(r"[\x00-\x1f\x7f]", "", base).strip().strip(".")
    base = re.sub(r"[^\w.\-가-힣]+", "_", base, flags=re.UNICODE).strip("_")
    if not base:
        base = "gemini_image_%d" % index
    root, ext = os.path.splitext(base)
    if not root:
        root, ext = base, ""
    if ext.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        root = base
        ext = ".png"
    elif ext.lower() in (".jpg", ".jpeg"):
        ext = ".jpg"
    else:
        ext = ".png"
    root = root.strip("._") or ("gemini_image_%d" % index)
    if len(root) > 80:
        root = root[:80]
    return root + ext


_MIME_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}


def filename_for_mime(filename, mime_type):
    """실제 반환된 이미지 MIME에 맞게 확장자를 맞춘다."""
    mime = str(mime_type or "").split(";")[0].strip().lower()
    ext = _MIME_EXT.get(mime, ".png")
    root, _ = os.path.splitext(filename or "")
    if not root:
        root = "gemini_image"
    return root + ext


def normalize_image_specs(spec):
    """IMAGE_GEN JSON에서 이미지 항목을 검증/정규화한다.

    반환: (items, warnings)
      items: [{"index", "prompt", "aspect_ratio", "image_size", "filename"}]
    """
    items = []
    warnings = []
    raw_images = spec.get("images") if isinstance(spec, dict) else None
    if not isinstance(raw_images, list):
        return [], ["images 배열이 없습니다."]
    env_size = (os.environ.get("GEMINI_IMAGE_SIZE") or "").strip().upper()
    if env_size not in ALLOWED_IMAGE_SIZES:
        env_size = ""
    for idx, raw in enumerate(raw_images, 1):
        if not isinstance(raw, dict):
            warnings.append("%d번째 항목이 객체가 아니라 건너뜁니다." % idx)
            continue
        prompt = str(raw.get("prompt") or "").strip()
        if not prompt:
            warnings.append("%d번째 이미지에 prompt가 없어 건너뜁니다." % idx)
            continue
        if len(prompt) > MAX_PROMPT_CHARS_PER_IMAGE:
            prompt = prompt[:MAX_PROMPT_CHARS_PER_IMAGE]
        aspect = str(raw.get("aspect_ratio") or "").strip()
        if aspect and aspect not in ALLOWED_ASPECT_RATIOS:
            warnings.append(
                "%d번째 aspect_ratio '%s'는 지원하지 않아 %s로 대체합니다."
                % (idx, aspect[:20], DEFAULT_ASPECT_RATIO)
            )
            aspect = ""
        if not aspect:
            aspect = DEFAULT_ASPECT_RATIO
        size = str(raw.get("image_size") or "").strip().upper() or env_size
        if size and size not in ALLOWED_IMAGE_SIZES:
            size = ""
        items.append({
            "index": idx,
            "prompt": prompt,
            "aspect_ratio": aspect,
            "image_size": size,
            "filename": safe_filename(raw.get("filename"), idx),
        })
    return items, warnings


# ---------------------------------------------------------------------------
# Google Drive 업로드 (표준 라이브러리 + openssl CLI)
# ---------------------------------------------------------------------------

def _b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _load_service_account():
    """GOOGLE_DRIVE_SA_JSON 환경변수를 파싱해 dict로 반환. 없으면 None."""
    raw = (os.environ.get("GOOGLE_DRIVE_SA_JSON") or "").strip()
    if not raw:
        return None
    try:
        info = json.loads(raw)
    except Exception as exc:
        raise RuntimeError("GOOGLE_DRIVE_SA_JSON 파싱 실패: %s" % str(exc)[:120])
    if not isinstance(info, dict):
        raise RuntimeError("GOOGLE_DRIVE_SA_JSON 형식이 올바르지 않습니다.")
    email = str(info.get("client_email") or "").strip()
    key = str(info.get("private_key") or "").strip()
    if not email or not key:
        raise RuntimeError("GOOGLE_DRIVE_SA_JSON에 client_email 또는 private_key가 없습니다.")
    if "\\n" in key and "\n" not in key:
        key = key.replace("\\n", "\n")
    token_uri = str(info.get("token_uri") or "").strip() or DEFAULT_TOKEN_URI
    return {"client_email": email, "private_key": key, "token_uri": token_uri}


def _sign_rs256_openssl(signing_input, private_key):
    """openssl CLI로 RS256 서명을 만든다. 키는 0600 임시 파일에만 쓰고 즉시 삭제한다."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".pem", delete=True) as key_file:
        os.chmod(key_file.name, 0o600)
        key_file.write(private_key if private_key.endswith("\n") else private_key + "\n")
        key_file.flush()
        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_file.name],
            input=signing_input,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    if proc.returncode != 0:
        raise RuntimeError(
            "openssl RS256 서명 실패: %s" % proc.stderr.decode("utf-8", "replace").strip()[:200]
        )
    return proc.stdout


def get_drive_access_token():
    """Drive 액세스 토큰과 인증 방식을 반환한다.

    - GOOGLE_OAUTH_REFRESH_TOKEN + CLIENT_ID + CLIENT_SECRET이 모두 있으면 사용자 OAuth 위임을
      우선 사용한다. (파일 소유자가 대표님 본인이 되어 개인 My Drive 폴더에도 업로드 가능)
    - 없으면 GOOGLE_DRIVE_SA_JSON 서비스 계정 JWT(RS256)로 토큰을 교환한다.
    """
    refresh = (os.environ.get("GOOGLE_OAUTH_REFRESH_TOKEN") or "").strip()
    client_id = (os.environ.get("GOOGLE_OAUTH_CLIENT_ID") or "").strip()
    client_secret = (os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET") or "").strip()
    if refresh and client_id and client_secret:
        data = http_post_form(DEFAULT_TOKEN_URI, {
            "grant_type": "refresh_token",
            "refresh_token": refresh,
            "client_id": client_id,
            "client_secret": client_secret,
        })
        token = str((data or {}).get("access_token") or "").strip()
        if not token:
            raise RuntimeError("OAuth 액세스 토큰 응답이 비어 있습니다: %s" % str(data)[:200])
        return token, "oauth"

    sa = _load_service_account()
    if not sa:
        raise DriveNotConfiguredError("GOOGLE_DRIVE_SA_JSON 환경변수가 비어 있습니다.")
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    claims = {
        "iss": sa["client_email"],
        "scope": DRIVE_SCOPE,
        "aud": sa["token_uri"],
        "iat": now,
        "exp": now + 3600,
    }
    signing_input = ("%s.%s" % (
        _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        _b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8")),
    )).encode("ascii")
    signature = _sign_rs256_openssl(signing_input, sa["private_key"])
    assertion = signing_input.decode("ascii") + "." + _b64url(signature)
    data = http_post_form(sa["token_uri"], {
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": assertion,
    })
    token = str((data or {}).get("access_token") or "").strip()
    if not token:
        raise RuntimeError("서비스 계정 액세스 토큰 응답이 비어 있습니다: %s" % str(data)[:200])
    return token, "service_account"


def upload_image_to_drive(access_token, folder_id, filename, data, mime_type, timeout=120):
    """multipart/related 업로드로 Drive 폴더에 이미지 파일을 만든다.

    반환: {"id": str, "name": str, "link": str}
    """
    boundary = "sso_" + uuid.uuid4().hex
    metadata = json.dumps(
        {"name": filename, "parents": [folder_id]}, ensure_ascii=False
    ).encode("utf-8")
    body = b"".join([
        ("--" + boundary + "\r\n").encode("ascii"),
        b"Content-Type: application/json; charset=UTF-8\r\n\r\n",
        metadata,
        b"\r\n",
        ("--" + boundary + "\r\n").encode("ascii"),
        ("Content-Type: %s\r\n\r\n" % (mime_type or "application/octet-stream")).encode("ascii"),
        data,
        b"\r\n",
        ("--" + boundary + "--\r\n").encode("ascii"),
    ])
    url = (
        DRIVE_UPLOAD_URL
        + "?uploadType=multipart&supportsAllDrives=true&fields="
        + urllib.parse.quote("id,name,webViewLink", safe="")
    )
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": "Bearer " + access_token,
            "Content-Type": "multipart/related; boundary=" + boundary,
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = read_http_error(exc)
        if "storageQuotaExceeded" in detail:
            raise RuntimeError(
                "Drive 403 storageQuotaExceeded: 서비스 계정은 파일을 소유할 수 없어 "
                "개인 My Drive 폴더에 파일을 만들 수 없습니다. "
                "OAuth 사용자 토큰(GOOGLE_OAUTH_*)을 설정해야 합니다. (%s)" % detail[:200]
            )
        raise RuntimeError("Drive 업로드 실패: %s" % detail[:300])
    result = json.loads(raw) if raw.strip() else {}
    file_id = str(result.get("id") or "").strip()
    link = str(result.get("webViewLink") or "").strip()
    if not link and file_id:
        link = "https://drive.google.com/file/d/%s/view" % file_id
    if not link:
        raise RuntimeError("Drive 응답에 id/webViewLink가 없습니다: %s" % raw[:200])
    return {"id": file_id, "name": str(result.get("name") or filename), "link": link}


# ---------------------------------------------------------------------------
# IMAGE_GEN 실행
# ---------------------------------------------------------------------------

def process_image_request(api_key, spec, outside_text):
    """IMAGE_GEN 블록을 실행하고 Firebase에 게시할 메시지 문자열을 반환한다.

    원칙: 실제로 업로드된 이미지가 있을 때만 링크를 넣는다. 실패는 숨기지 않고
    원인을 짧게 밝힌다. 어떤 경우에도 가짜 링크나 완료 주장을 만들지 않는다.
    """
    items, warnings = normalize_image_specs(spec)
    reply_template = str(spec.get("reply") or "").strip() if isinstance(spec, dict) else ""
    reply_template = reply_template or (outside_text or "").strip()

    if not items:
        detail = "; ".join(warnings) or "이미지 요청 내용이 비어 있습니다."
        log("[warn] IMAGE_GEN 요청에 유효한 이미지가 없습니다: %s" % detail)
        return (
            "이미지를 만들려고 했는데 요청 형식을 읽지 못했어요. (%s) "
            "다시 지시해 주시면 바로 시도할게요." % detail
        )
    max_images = max_images_per_run()
    if len(items) > max_images:
        warnings.append(
            "한 번에 최대 %d장까지만 생성할 수 있어 앞의 %d장만 처리했어요." % (
                max_images, max_images)
        )
        items = items[:max_images]

    folder_id = drive_folder_id()

    # 설정/인증을 먼저 확인한다. 업로드가 불가능하면 이미지 생성 비용을 쓰지 않는다.
    try:
        access_token, auth_kind = get_drive_access_token()
        log("[info] Drive 인증 방식: %s · 대상 폴더 %s" % (auth_kind, folder_id))
    except DriveNotConfiguredError as exc:
        log("[error] 드라이브 업로드 설정 없음: %s" % str(exc)[:200])
        return (
            "이미지를 만들어 달라는 요청을 받았지만, 구글 드라이브 업로드 설정이 아직 없어서 "
            "이미지를 생성하지 못했어요. (%s) 설정을 확인해 주시면 바로 만들어서 올릴게요." % str(exc)[:200]
        )
    except Exception as exc:
        detail = describe_exception(exc)
        log("[error] 드라이브 인증 실패: %s" % detail)
        return (
            "이미지를 만들어 달라는 요청을 받았지만, 구글 드라이브 인증에 실패해서 "
            "이미지를 생성하지 못했어요. (원인: %s) 설정을 확인해 주시면 다시 시도할게요." % detail
        )

    uploaded = []
    failures = []

    for item in items:
        try:
            res = generate_image(
                api_key, item["prompt"], item["aspect_ratio"], item.get("image_size") or ""
            )
        except Exception as exc:
            detail = describe_exception(exc)
            failures.append("#%d(%s) 생성 실패: %s" % (item["index"], item["filename"], detail))
            log("[warn] 이미지 생성 실패 #%d: %s" % (item["index"], detail))
            continue
        log("[info] 이미지 생성 성공 #%d · 모델 %s · %s · %.1fKB" % (
            item["index"], res.get("model"), res.get("mime_type"), len(res["data"]) / 1024.0))
        filename = filename_for_mime(item["filename"], res["mime_type"])
        try:
            info = upload_image_to_drive(
                access_token, folder_id, filename, res["data"], res["mime_type"]
            )
        except Exception as exc:
            detail = describe_exception(exc)
            failures.append("#%d(%s) 업로드 실패: %s" % (item["index"], filename, detail))
            log("[warn] 드라이브 업로드 실패 #%d: %s" % (item["index"], detail))
            continue
        uploaded.append({"index": item["index"], "filename": info["name"], "link": info["link"]})
        log("[info] 드라이브 업로드 완료 #%d → %s" % (item["index"], info["link"]))

    if uploaded:
        links_text = "\n".join(
            "%d. %s — %s" % (i, u["filename"], u["link"]) for i, u in enumerate(uploaded, 1)
        )
        text = reply_template or "이미지를 만들어 구글 드라이브에 올렸어요."
        if "{LINKS}" in text:
            text = text.replace("{LINKS}", links_text)
        else:
            text = text.rstrip() + "\n\n" + links_text
        extra = []
        if warnings:
            extra.append("참고: " + " / ".join(warnings))
        if failures:
            extra.append("⚠️ 일부는 완료하지 못했어요: " + " / ".join(failures))
        if extra:
            text = text.rstrip() + "\n\n" + "\n".join(extra)
        return text.strip()

    log("[error] 이미지 생성/업로드가 하나도 완료되지 않았습니다.")
    lines = ["이미지를 만들어 드라이브에 올리려고 했지만 완료된 이미지가 없어서 링크를 올리지 못했어요."]
    if failures:
        lines.append("원인: " + " / ".join(failures))
    if warnings:
        lines.append("참고: " + " / ".join(warnings))
    return "\n".join(lines).strip()


# ---------------------------------------------------------------------------
# 응답 판정
# ---------------------------------------------------------------------------

_NO_REPLY_RE = re.compile(r"^no[\s_\-]*reply[.!]*$", re.IGNORECASE)


def is_no_reply(text):
    """응답이 비어 있거나 NO_REPLY이면 True."""
    if not text:
        return True
    cleaned = text.strip()
    # 코드펜스·따옴표 등으로 감싼 경우까지 정리
    cleaned = cleaned.strip("`").strip()
    cleaned = cleaned.strip('"\'').strip()
    if not cleaned:
        return True
    return bool(_NO_REPLY_RE.match(cleaned))


def check_drive_auth_readonly():
    """수동 실행(workflow_dispatch) 시 유료 이미지 API 없이 드라이브 인증·폴더 접근만 점검한다."""
    folder_id = (os.environ.get("GOOGLE_DRIVE_FOLDER_ID") or DEFAULT_DRIVE_FOLDER_ID).strip()
    try:
        access_token, auth_kind = get_drive_access_token()
    except Exception as exc:
        log("[auth-check] 드라이브 인증 실패: %s" % str(exc)[:300])
        return False
    log("[auth-check] 드라이브 토큰 발급 성공 (방식=%s)" % auth_kind)
    url = "https://www.googleapis.com/drive/v3/files/%s?fields=id,name,mimeType&supportsAllDrives=true" % urllib.parse.quote(folder_id, safe="")
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + access_token})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            meta = json.loads(resp.read().decode("utf-8"))
        log("[auth-check] 폴더 접근 성공: name=%s, mimeType=%s" % (meta.get("name"), meta.get("mimeType")))
        return True
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        log("[auth-check] 폴더 접근 실패: HTTP %d: %s" % (exc.code, detail))
        return False
    except Exception as exc:
        log("[auth-check] 폴더 접근 실패: %s" % str(exc)[:300])
        return False


def main():
    now_ms = int(time.time() * 1000)
    log("[start] 제미나이 정기 확인 · 지금 %s KST" % kst_str(now_ms, "%Y-%m-%d %H:%M:%S"))

    if os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
        check_drive_auth_readonly()

    try:
        messages = load_messages()
    except Exception as exc:
        log("[error] Firebase 메시지 조회 실패: %s" % str(exc)[:300])
        return 1

    last_gemini_ts, new_messages, window_count = select_new_messages(messages, now_ms)
    log("[info] 전체 %d건 · 최근 24시간 %d건 · 제미나이 마지막 메시지 %s · 새 메시지 %d건"
        % (len(messages), window_count,
           kst_str(last_gemini_ts, "%Y-%m-%d %H:%M:%S") if last_gemini_ts else "없음",
           len(new_messages)))
    if not new_messages:
        log("[done] 새 메시지가 없어 바로 종료합니다. (Firebase 쓰기 없음)")
        return 0

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        log("[error] GEMINI_API_KEY 환경변수가 비어 있습니다.")
        return 1

    prompt = build_user_prompt(new_messages, now_ms)
    try:
        reply, model = generate_reply(api_key, prompt)
    except Exception as exc:
        log("[error] %s" % str(exc)[:500])
        return 1
    log("[info] 모델 %s 응답 길이 %d자" % (model, len(reply)))

    if is_no_reply(reply):
        log("[done] 답장 불필요(NO_REPLY) → Firebase에 쓰지 않고 종료합니다.")
        return 0

    spec, outside_text, parse_error = extract_image_request(reply)
    if spec is not None:
        image_count = len(spec.get("images")) if isinstance(spec.get("images"), list) else 0
        log("[info] IMAGE_GEN 블록 감지 → 이미지 %d장 요청" % image_count)
        try:
            final_text = process_image_request(api_key, spec, outside_text)
        except Exception as exc:  # 예기치 못한 오류도 성공 주장 없이 안내한다.
            log("[error] 이미지 처리 중 예기치 못한 오류: %s" % str(exc)[:300])
            final_text = (
                "이미지를 만들려고 했지만 처리 중 오류가 나서 완료하지 못했어요. "
                "잠시 후 다시 지시해 주시면 다시 시도할게요."
            )
    elif parse_error or IMAGE_GEN_START in reply:
        log("[warn] 이미지 요청 블록 해석 실패: %s" % (parse_error or "마커만 있고 블록이 닫히지 않음"))
        final_text = (
            "이미지 생성 요청을 받았지만 형식이 올바르지 않아 만들지 못했어요. "
            "다시 지시해 주시면 바로 시도할게요."
        )
    else:
        final_text = reply

    try:
        push_id = post_gemini_message(final_text, int(time.time() * 1000))
    except Exception as exc:
        log("[error] Firebase 쓰기 실패: %s" % str(exc)[:300])
        return 1
    log("[done] 제미나이 답장 게시 완료 (pushId=%s, %d자)" % (push_id, len(final_text)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
