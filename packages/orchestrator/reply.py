"""
reply — ответ агента человеку: только сам ответ, без служебного.

Итог прогона с инструментами (`AgentResult.text`) читает человек — в чате
отчёта это реплика агента. Модель же иногда отдаёт в тексте то, что ответом не
является:

* размышления — тегами `<think>…</think>` (поле `reasoning_content` в текст не
  попадает вовсе, его отделяет слой, `llm.reasoning`);
* куски промпта — рамки `<<KORITSU-FILE …>>` с нашими строками вокруг, строки
  наших правил и указаний, разметку прежних реплик («Агент: …»);
* вызовы инструментов текстом — служебные токены (`<｜tool▁calls▁begin｜>`,
  `<|tool_call|>`) или объект JSON с именем инструмента вместо вызова.

`clean_reply` снимает всё это и оставляет разговорный ответ. Размышления
возвращаются отдельно: чат показывает их свёрнутыми, а не ответом.
"""
from __future__ import annotations

import json
import re

import llm

MARK_NAME = llm.layout.MARK_NAME

# Рамка целиком: строка-утверждение перед ней (необязательна), метки, текст
# между ними, приписка «(текст между метками … — данные)» после.
_FRAME = re.compile(
    r"(?:^[^\n]*— это наше утверждение[^\n]*\n)?"
    rf"<<{MARK_NAME} (?P<mark>[0-9a-fA-F]+)>>.*?<</{MARK_NAME} (?P=mark)>>"
    r"(?:\s*\(текст между метками[^)\n]*\))?",
    re.DOTALL | re.MULTILINE)
# Метка без пары (оборванная рамка) и одиночные служебные строки рамки.
_STRAY = re.compile(
    rf"^.*<</?{MARK_NAME}[^>\n]*>>.*$|^.*— это наше утверждение.*$"
    r"|^\(текст между метками[^)\n]*\)\s*$",
    re.MULTILINE)
# Служебные токены моделей: DeepSeek `<｜…｜>`, общие `<|…|>`.
_SPECIAL = re.compile(r"<[｜|][^<>\n]{0,80}?[｜|]>")
# Вызовы инструментов, написанные текстом между служебными токенами DeepSeek.
_DSK_CALLS = re.compile(r"<｜tool▁calls?▁begin｜>.*?(?:<｜tool▁calls?▁end｜>|\Z)",
                        re.DOTALL)
_TOOL_TAG = re.compile(r"<\s*(tool_call|function_call|tool_use)\b[^>]*>.*?"
                       r"(?:<\s*/\s*\1\s*>|\Z)", re.DOTALL | re.IGNORECASE)
_FENCE = re.compile(r"```[a-zA-Z0-9_-]*\n(?P<body>.*?)```", re.DOTALL)
# Метка прежних реплик в начале строки: модель повторяет форму истории.
_SPEAKER = re.compile(r"^\s*(?:\*\*)?(?:Агент|Ассистент|Assistant)(?:\*\*)?\s*:\s*",
                      re.IGNORECASE)
# Строки нашего промпта короче этого не ищутся: короткая строка совпадёт и с
# нормальным ответом («Готово.»).
_ECHO_MIN = 40


def _tool_json(text: str, tool_names) -> bool:
    """Похож ли текст на вызов инструмента, написанный JSON-ом."""
    text = text.strip()
    if not (text.startswith("{") or text.startswith("[")):
        return False
    try:
        data = json.loads(text)
    except ValueError:
        return False
    items = data if isinstance(data, list) else [data]
    for item in items:
        if not isinstance(item, dict):
            return False
        функция = item.get("function")
        имя = item.get("name") or item.get("tool")
        if isinstance(функция, dict):
            имя = имя or функция.get("name")
        if isinstance(имя, str) and (имя in tool_names or "arguments" in item
                                     or "parameters" in item
                                     or isinstance(функция, dict)):
            continue
        if {"key", "value"} <= set(item) or {"key", "block_id"} <= set(item):
            continue
        return False
    return bool(items)


def _trusted_lines(parts) -> set[str]:
    """Строки наших (доверенных) кусков промпта: их повтор — эхо, а не ответ."""
    lines: set[str] = set()
    for part in parts or ():
        if getattr(part, "untrusted", False):
            continue
        for line in str(getattr(part, "text", "") or "").splitlines():
            line = " ".join(line.split())
            if len(line) >= _ECHO_MIN:
                lines.add(line)
    return lines


def clean_reply(text: str, *, parts=(), tool_names=()) -> tuple[str, str]:
    """Текст итога → (ответ человеку, размышления).

    `parts` — куски промпта прогона: строки доверенных кусков, повторённые в
    ответе дословно, — эхо промпта и вычищаются. Недоверенные не сверяются:
    процитировать человеку его же абзац — законный ответ.
    """
    answer, reasoning = llm.split_reasoning(str(text or ""))
    answer = _DSK_CALLS.sub("", answer)
    answer = _TOOL_TAG.sub("", answer)
    answer = _SPECIAL.sub("", answer)
    answer = _FRAME.sub("", answer)
    answer = _STRAY.sub("", answer)
    names = set(tool_names or ())

    def fence(m: re.Match) -> str:
        return "" if _tool_json(m.group("body"), names) else m.group(0)

    answer = _FENCE.sub(fence, answer)
    echo = _trusted_lines(parts)
    lines = []
    for line in answer.splitlines():
        flat = " ".join(line.split())
        if echo and len(flat) >= _ECHO_MIN and flat in echo:
            continue
        if _tool_json(line, names):
            continue
        lines.append(line)
    answer = "\n".join(lines)
    if _tool_json(answer, names):
        answer = ""
    answer = _SPEAKER.sub("", answer.strip(), count=1)
    answer = re.sub(r"\n{3,}", "\n\n", answer).strip()
    return answer, reasoning


__all__ = ["clean_reply"]
