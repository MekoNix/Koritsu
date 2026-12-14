"""
reasoning — размышления модели отдельно от ответа.

Модели с размышлениями отдают их двумя способами, и оба надо уметь отделить:

* **полем** — `reasoning_content` (DeepSeek, vLLM), `reasoning` (OpenRouter):
  бэкенд кладёт такие куски в `Chunk(kind="reasoning")`, в текст они не
  попадают вовсе;
* **тегами в тексте** — `<think>…</think>` (R1-дистилляты, Qwen, часть
  шлюзов). Тогда размышление приезжает в `content` вперемешку с ответом, и
  без разбора оно стало бы ответом: человек прочитал бы черновик модели, а
  значение тега получило бы его же.

`split_reasoning` — единственное место, где теги снимаются. Зовёт его
`Backend.complete` для каждого ответа, так что `Result.text` размышлений не
содержит ни на каком поставщике, а `Result.reasoning` хранит их отдельно.
"""
from __future__ import annotations

import re

# Имена тегов размышлений, встречающиеся у моделей и шлюзов.
_TAGS = ("think", "thinking", "reasoning", "thought")
_NAMES = "|".join(_TAGS)
_OPEN = re.compile(rf"<\s*({_NAMES})\s*>", re.IGNORECASE)
_CLOSE = re.compile(rf"<\s*/\s*({_NAMES})\s*>", re.IGNORECASE)


def split_reasoning(text: str) -> tuple[str, str]:
    """Текст ответа → (ответ без размышлений, размышления).

    Три случая, кроме простого «тегов нет»:

    * `<think>…</think>` — содержимое уходит в размышления, где бы ни стояло;
    * `<think>` без закрытия — ответ оборвался посреди размышления: всё после
      открытия — размышление, ответа там нет;
    * `</think>` без открытия — так пишут модели, у которых открывающий тег
      стоит в шаблоне чата и в ответ не попадает: всё до закрытия —
      размышление.
    """
    text = str(text or "")
    if not text or "<" not in text:
        return text, ""
    мысли: list[str] = []
    ответ: list[str] = []
    pos = 0
    # Закрытие без открытия перед ним: всё до него — размышление.
    first_open = _OPEN.search(text)
    first_close = _CLOSE.search(text)
    if first_close and (first_open is None or first_close.start() < first_open.start()):
        мысли.append(text[:first_close.start()])
        pos = first_close.end()
    while True:
        m = _OPEN.search(text, pos)
        if m is None:
            ответ.append(text[pos:])
            break
        ответ.append(text[pos:m.start()])
        close = _CLOSE.search(text, m.end())
        if close is None:
            мысли.append(text[m.end():])
            break
        мысли.append(text[m.end():close.start()])
        pos = close.end()
    answer = "".join(ответ)
    # Висячие закрывающие теги без пары — мусор разметки, не ответ.
    answer = _CLOSE.sub("", answer)
    reasoning = "\n\n".join(s.strip() for s in мысли if s.strip())
    return answer.strip() if мысли else answer, reasoning


__all__ = ["split_reasoning"]
