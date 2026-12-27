"""SimLab's server. The simulator itself runs in the browser (api/static/sim),
so this only delivers the page and passes questions on to the AI helper."""

import json
import os
import time
import urllib.error
import urllib.request
from collections import defaultdict, deque

from flask import Flask, jsonify, render_template, request

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024

DEVICES = ("8051", "8085")
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODEL = "openai/gpt-oss-20b"

MAX_QUESTION = 1000
MAX_CODE = 8000
MAX_STATE = 1000

# Questions per minute for each visitor on the shared key. Each serverless instance
# counts on its own, so this slows abuse down but isn't a hard cap.
RATE_LIMIT = 8
RATE_WINDOW = 60
_recent = defaultdict(deque)


def _too_many(visitor):
    now = time.monotonic()
    if len(_recent) > 5000:
        _recent.clear()
    seen = _recent[visitor]
    while seen and now - seen[0] > RATE_WINDOW:
        seen.popleft()
    if len(seen) >= RATE_LIMIT:
        return True
    seen.append(now)
    return False


def _text(data, name, limit):
    value = data.get(name)
    return value.strip()[:limit] if isinstance(value, str) else ""


def _error(message, status):
    return jsonify(error=message), status


@app.after_request
def _headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    return response


@app.get("/")
def main():
    device = request.args.get("device")
    return render_template(
        "index.html",
        device=device if device in DEVICES else "8051",
        has_server_key=bool(os.environ.get("GROQ_API_KEY")),
    )


@app.post("/api/ai-help")
def ai_help():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("The question didn't arrive in a readable form", 400)

    question = _text(data, "message", MAX_QUESTION)
    if not question:
        return _error("Type a question first", 400)
    device = data.get("device_name")
    if device not in DEVICES:
        device = "8051"

    own_key = _text(data, "api_key", 200)
    key = own_key or os.environ.get("GROQ_API_KEY")
    if not key:
        return _error("Add a free Groq key from console.groq.com to use the helper", 400)
    if not own_key:
        visitor = request.headers.get("x-real-ip") or request.remote_addr or "?"
        if _too_many(visitor):
            return _error("That's a lot of questions at once. Wait a minute and ask again", 429)

    context = f"My program:\n{_text(data, 'code', MAX_CODE) or '(empty)'}"
    state = _text(data, "state", MAX_STATE)
    if state:
        context += f"\n\nSimulator state:\n{state}"

    payload = {
        "model": GROQ_MODEL,
        "messages": [
            {
                "role": "system",
                "content": (
                    f"You help college students with Intel {device} assembly in a simulator. "
                    "Answer in plain English and in at most 150 words. Point to exact lines. "
                    "Give a hint before a full solution. Use plain text without Markdown. "
                    f"Only use real {device} instructions, and say so when you are unsure."
                ),
            },
            {"role": "user", "content": f"{context}\n\nMy question: {question}"},
        ],
        # This model thinks before it answers, and that counts towards the limit.
        "max_completion_tokens": 1500,
        "reasoning_effort": "low",
        "include_reasoning": False,
        "temperature": 0.3,
    }
    try:
        call = urllib.request.Request(
            GROQ_URL,
            data=json.dumps(payload).encode(),
            headers={
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
                "User-Agent": "python-client/1.0",
            },
        )
        with urllib.request.urlopen(call, timeout=20) as reply:
            answer = json.load(reply)["choices"][0]["message"]["content"]
        return jsonify(message=answer)
    except urllib.error.HTTPError as e:
        app.logger.warning("Groq answered %s", e.code)
        if e.code in (401, 403):
            return _error("Groq didn't accept the key. Check it and try again", 502)
        if e.code == 429:
            return _error("The free AI limit is used up for now. Try again in a minute", 429)
        return _error("The AI helper isn't available right now. Try again later", 502)
    except (OSError, ValueError, KeyError, IndexError, TypeError) as e:
        app.logger.warning("AI helper failed: %s", type(e).__name__)
        return _error("The AI helper isn't available right now. Try again later", 502)
