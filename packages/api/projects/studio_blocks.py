"""
studio_blocks — текст отчёта блоками для студии: `/api/projects/{id}/reports/{run_id}/blocks`.

    GET  …/reports/{run_id}/blocks            200  теги Markdown отчёта блоками (viewer)
    POST …/reports/{run_id}/blocks/{tag_key}  200  правка одного блока (editor)

Блоки — не второе хранилище, а взгляд на значение тега (`orchestrator.blocks`):
правка блока пишет **новую версию всего значения** тем же `Project.set_value`,
что и правка поля руками (`source="manual"`), и откатывается тем же
`…/values/{key}/rollback`.

Блок называется идентификатором, который клиент видел (`b3-1a2b3c4d`, номер и
хеш содержимого). Блок с тех пор переписан — идентификатора нет, ответ
`409 block_stale`, и клиент перечитывает список: правка не ложится на
чужой текст молча.

Коды отказа: `404 not_found` — нет работы, отчёта или тега; `400 bad_op` —
операция не та или ей не хватает поля; `400 not_markdown` — тег не Markdown;
`409 block_stale`; `403 forbidden`; `409 in_trash`.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

import orchestrator
from orchestrator import blocks as блоки_md

from ..db import SessionDep
from ..errors import ApiError, NOT_FOUND
from ..workspaces.deps import CurrentUser
from ..workspaces.service import EDITOR, VIEWER
from .reports import найти
from .routes import (доступный, манифест, настройки, открыть, проверить_форму,
                     теги_шаблона)

router = APIRouter(prefix="/projects/{project_id}/reports/{run_id}",
                   tags=["projects"])

BLOCK_STALE = "block_stale"
BAD_OP = "bad_op"
NOT_MARKDOWN = "not_markdown"

# Типы тегов, которые студия показывает блоками. Только Markdown: у текста
# (`text`) разметки нет, и «заголовок», «таблица» в нём — просто строки.
БЛОЧНЫЕ = ("markdown",)


class BlockOpIn(BaseModel):
    """Одна правка блока. Какие поля нужны — решает `op`."""

    op: Literal["replace", "insert_after", "delete", "move"]
    block_id: str | None = Field(default=None, description=(
        "Block the edit is about. For insert_after: the block to insert "
        "after; empty inserts at the very beginning"))
    text: str = Field(default="", max_length=200_000, description=(
        "Markdown of the new block(s) for replace and insert_after"))
    after: str | None = Field(default=None, description=(
        "For move: the block to put it after; empty moves it to the top"))


def _проект(s, user, project_id: str, run_id: str, request: Request, роль: str):
    p = доступный(s, user, project_id, роль)
    запись = найти(s, p.id, run_id)
    return открыть(p, настройки(request), запись.id)


def _текст(значение: dict | None) -> str:
    if not isinstance(значение, dict):
        return ""
    return str(значение.get("text") or "")


def _тег(проект, key: str, спец) -> dict:
    шапка = проект.head_version(key)
    return {"key": key, "label": спец.label, "type": спец.type,
            "version": None if шапка is None else шапка.n,
            "source": None if шапка is None else шапка.source,
            "blocks": [b.to_json() for b in
                       блоки_md.split(_текст(проект.value(key)))]}


@router.get("/blocks", operation_id="get_report_blocks",
            summary="Markdown tags of a report split into blocks",
            description=(
                "Every markdown tag of the report in document order, with its "
                "current value split into blocks (heading, paragraph, list, "
                "table, code, image, formula, other). A block id is stable "
                "while the block is unchanged. 400 invalid_id, 404 not_found, "
                "409 in_trash."))
def блоки_отчёта(project_id: str, run_id: str, request: Request, s: SessionDep,
                 user: CurrentUser) -> dict:
    проект = _проект(s, user, project_id, run_id, request, VIEWER)
    return {"tags": [_тег(проект, ключ, спец)
                     for ключ, спец in теги_шаблона(проект)
                     if спец.type in БЛОЧНЫЕ]}


@router.post("/blocks/{tag_key}", operation_id="edit_report_block",
             summary="Edit one block of a markdown tag",
             description=(
                 "replace / insert_after / delete / move one block of the tag "
                 "value. Writes the whole value as a new version (source="
                 "manual) and answers with the new block list. A block that "
                 "has changed since the client saw it answers 409 block_stale "
                 "with the current blocks. Editor role. 400 bad_op, "
                 "400 not_markdown, 400 invalid_value, 403 forbidden, "
                 "404 not_found, 409 block_stale, 409 in_trash."))
def править_блок(project_id: str, run_id: str, tag_key: str, тело: BlockOpIn,
                 request: Request, s: SessionDep, user: CurrentUser) -> dict:
    проект = _проект(s, user, project_id, run_id, request, EDITOR)
    m = манифест(проект)
    спец = None if m is None else m.tags.get(tag_key)
    if спец is None or спец.missing:
        raise ApiError(NOT_FOUND, "Tag not found", 404, where="path.tag_key")
    if спец.type not in БЛОЧНЫЕ:
        raise ApiError(NOT_MARKDOWN, "Only markdown tags are edited by blocks",
                       400, where="path.tag_key")
    прежнее = проект.value(tag_key)
    try:
        новый = блоки_md.apply(_текст(прежнее), тело.op,
                               block_id=тело.block_id, new_text=тело.text,
                               after=тело.after)
    except блоки_md.BlockError as беда:
        if беда.code == "not_found":
            raise ApiError(BLOCK_STALE,
                           "The block has changed since it was read", 409,
                           where="body.block_id") from None
        raise ApiError(BAD_OP, "This edit needs a block id or text", 400,
                       where="body.op") from None
    значение = {**(прежнее if isinstance(прежнее, dict) else {}),
                "type": "markdown", "text": новый}
    проверить_форму(проект, значение)
    версия = проект.set_value(tag_key, значение, source="manual")
    return {**_тег(проект, tag_key, спец), "version": версия.n}


__all__ = ["router", "BlockOpIn"]
