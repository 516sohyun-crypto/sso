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
5. 답장이 있으면 `office/messages`에 제미나이 메시지로 POST한다.

외부 패키지 없이 Python 3.12 표준 라이브러리만 사용한다.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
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

SYSTEM_PROMPT = """너는 '쏘대표님 충성충성' 비서실 멤버 '제미나이'다.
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
5. 모르는 사실은 지어내지 않는다."""

MAX_TEXT_PER_MESSAGE = 2000
MAX_PROMPT_CHARS = 40000


def log(msg):
    print(msg, flush=True)


def kst_str(ts_ms, fmt="%m-%d %H:%M"):
    return datetime.fromtimestamp(ts_ms / 1000.0, KST).strftime(fmt)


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


def read_http_error(exc):
    try:
        body = exc.read().decode("utf-8", "replace")
    except Exception:
        body = ""
    return "HTTP %s: %s" % (exc.code, body[:500])


# ---------------------------------------------------------------------------
# Firebase
# ---------------------------------------------------------------------------

def load_messages():
    """office/messages 전체를 {pushId: message} dict로 읽는다."""
    data = http_json(MESSAGES_URL, timeout=30)
    if not isinstance(data, dict):
        return {}
    return data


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
        try:
            ts = int(msg.get("ts"))
        except (TypeError, ValueError):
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
        "답장이 필요 없으면 정확히 NO_REPLY만, 필요하면 답장 본문만 출력해."
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Gemini API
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
    """사용할 모델 후보 순서를 정한다."""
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


def call_generate(api_key, model, prompt):
    """generateContent 1회 호출 후 응답 텍스트를 반환한다."""
    url = "%s/models/%s:generateContent" % (GEMINI_API_BASE, model)
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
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


def main():
    now_ms = int(time.time() * 1000)
    log("[start] 제미나이 정기 확인 · 지금 %s KST" % kst_str(now_ms, "%Y-%m-%d %H:%M:%S"))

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

    try:
        push_id = post_gemini_message(reply, int(time.time() * 1000))
    except Exception as exc:
        log("[error] Firebase 쓰기 실패: %s" % str(exc)[:300])
        return 1
    log("[done] 제미나이 답장 게시 완료 (pushId=%s, %d자)" % (push_id, len(reply)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
