"""
blocks — значение тега Markdown как список блоков, и правка по блоку.

Студия отчёта (`/reports/<работа>/<отчёт>/studio`) показывает текст отчёта не
одним полем, а документом из блоков: заголовок, абзац, список, таблица, код,
формула, картинка. Человек и агент правят блок, а хранится по-прежнему одна
строка Markdown — значение тега, с версиями и историей (`Project.set_value`).
Второго хранилища «блоков» нет намеренно: сборка отчёта (`hokoku`) читает
Markdown, и всякая вторая форма разошлась бы с ней на первой правке.

**Идентификатор блока — номер и хеш содержимого** (`b3-1a2b3c4d`). Он стабилен,
пока блок не меняли, и меняется вместе с ним — это и есть защита от правки
поверх чужой: клиент называет блок, который видел, и если блок с тех пор
переписан, идентификатора в списке больше нет и правка получает отказ, а не
ложится не туда.

Разбор — по пустым строкам, как у `hokoku.markdown.parse`: огороженный код
(```), формула ($$ … $$) и таблица держатся одним блоком, заголовок — всегда
отдельным, даже если абзац начат без пустой строки. Сборка обратно — блоки
через пустую строку; лишние пустые строки при этом пропадают, и это не потеря:
в Markdown они ничего не значат.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

from .errors import OrchestratorError

KINDS = ("heading", "paragraph", "list", "table", "code", "image", "formula",
         "other")
OPS = ("replace", "insert_after", "delete", "move")

_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_MATH = re.compile(r"^\s*\$\$")
_HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+\S")
_LIST = re.compile(r"^\s*([-*+]|\d+[.)])\s+")
_TABLE = re.compile(r"^\s*\|")
_IMAGE = re.compile(
    r"^\s*!\[(?P<caption>[^\]]*)\]\((?P<src>[^)\s]+)\)"
    r"(?:\{(?P<attrs>[^}]*)\})?\s*$")


@dataclass
class Block:
    id: str
    kind: str
    text: str
    level: int | None = None
    image: dict | None = None

    def to_json(self) -> dict:
        out: dict = {"id": self.id, "kind": self.kind, "text": self.text}
        if self.level is not None:
            out["level"] = self.level
        if self.image is not None:
            out["image"] = dict(self.image)
        return out


class BlockError(OrchestratorError):
    """Правка блока не применима: блока нет (`code="not_found"`) или операция
    не та (`code="bad_op"`). Код едет наружу, чтобы служба и агент различали
    «переписан с тех пор» и «спросили не то»."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _chunks(text: str) -> list[str]:
    """Markdown → куски исходника по пустым строкам с учётом кода и формул."""
    lines = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    buf: list[str] = []

    def flush():
        if buf:
            out.append("\n".join(buf).strip("\n"))
            buf.clear()

    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            flush()
            i += 1
            continue
        m = _FENCE.match(line)
        if m:
            flush()
            fence = m.group(1)
            closing = re.compile(r"^\s*" + re.escape(fence[0]) + "{"
                                 + str(len(fence)) + r",}\s*$")
            body = [line]
            i += 1
            while i < len(lines):
                body.append(lines[i])
                i += 1
                if closing.match(body[-1]):
                    break
            out.append("\n".join(body))
            continue
        if _MATH.match(line):
            flush()
            body = [line]
            rest = line.strip()[2:]
            i += 1
            if "$$" not in rest:
                while i < len(lines):
                    body.append(lines[i])
                    i += 1
                    if "$$" in body[-1]:
                        break
            out.append("\n".join(body))
            continue
        if _HEADING.match(line):
            flush()
            out.append(line.strip())
            i += 1
            continue
        if _IMAGE.match(line):
            flush()
            out.append(line.strip())
            i += 1
            continue
        buf.append(line)
        i += 1
    flush()
    return [c for c in out if c.strip()]


def _attrs(raw: str | None) -> dict:
    out: dict = {}
    for a in (raw or "").replace(",", " ").split():
        k, _, v = a.partition("=")
        if k == "width" and v:
            try:
                out["width"] = int(float(v.rstrip("%")))
            except ValueError:
                pass
    return out


def _classify(chunk: str) -> tuple[str, int | None, dict | None]:
    first = chunk.lstrip("\n").split("\n", 1)[0]
    if _FENCE.match(first):
        return "code", None, None
    if _MATH.match(first):
        return "formula", None, None
    m = _HEADING.match(first)
    if m:
        return "heading", len(m.group(1)), None
    m = _IMAGE.match(chunk) if "\n" not in chunk.strip() else None
    if m:
        image = {"src": m.group("src")}
        if m.group("caption"):
            image["caption"] = m.group("caption")
        image.update(_attrs(m.group("attrs")))
        return "image", None, image
    if _TABLE.match(first):
        return "table", None, None
    if _LIST.match(first):
        return "list", None, None
    if first.lstrip().startswith((">", "<")):
        return "other", None, None
    return "paragraph", None, None


def block_id(index: int, text: str) -> str:
    """Идентификатор блока: номер и первые 8 знаков sha1 содержимого."""
    digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
    return f"b{index}-{digest}"


def split(text: str) -> list[Block]:
    """Markdown → блоки по порядку документа."""
    out = []
    for i, chunk in enumerate(_chunks(text)):
        kind, level, image = _classify(chunk)
        out.append(Block(id=block_id(i, chunk), kind=kind, text=chunk,
                         level=level, image=image))
    return out


def join(blocks) -> str:
    """Блоки (или их тексты) → Markdown через пустую строку."""
    texts = [b.text if isinstance(b, Block) else str(b) for b in blocks]
    return "\n\n".join(t.strip("\n") for t in texts if t and t.strip())


def _index(blocks: list[Block], bid: str) -> int:
    for i, b in enumerate(blocks):
        if b.id == bid:
            return i
    known = ", ".join(b.id for b in blocks) or "блоков нет"
    raise BlockError("not_found",
                     f"блока {bid!r} нет: его переписали или удалили с тех пор "
                     f"(есть: {known})")


def apply(text: str, op: str, *, block_id: str | None = None,
          new_text: str = "", after: str | None = None) -> str:
    """Одна правка по блоку → новый Markdown.

    `replace` — блок `block_id` заменяется текстом `new_text` (может стать
    несколькими блоками или пустотой); `insert_after` — `new_text` встаёт после
    блока `block_id`, а без него — в начало; `delete` — блок пропадает; `move` —
    блок `block_id` переезжает после блока `after` (без него — в начало).
    """
    if op not in OPS:
        raise BlockError("bad_op", f"операция — {', '.join(OPS)}, а не {op!r}")
    blocks = split(text)
    texts = [b.text for b in blocks]
    if op == "insert_after":
        if not str(new_text or "").strip():
            raise BlockError("bad_op", "вставлять нечего: текст пуст")
        at = 0 if not block_id else _index(blocks, block_id) + 1
        texts.insert(at, new_text)
        return join(texts)
    if not block_id:
        raise BlockError("bad_op", f"операции {op!r} нужен идентификатор блока")
    i = _index(blocks, block_id)
    if op == "replace":
        texts[i] = new_text
    elif op == "delete":
        del texts[i]
    else:  # move
        moving = texts[i]
        if after == block_id:
            return join(texts)
        j = 0 if not after else _index(blocks, after) + 1
        texts.insert(j, moving)
        del texts[i if j > i else i + 1]
    return join(texts)


def outline(text: str, width: int = 80) -> str:
    """Список блоков строками «id · вид · начало текста» — для модели."""
    lines = []
    for b in split(text):
        head = " ".join(b.text.split())
        if len(head) > width:
            head = head[:width - 1] + "…"
        lines.append(f"{b.id} · {b.kind} · {head}")
    return "\n".join(lines)


__all__ = ["Block", "BlockError", "KINDS", "OPS", "apply", "block_id", "join",
           "outline", "split"]
