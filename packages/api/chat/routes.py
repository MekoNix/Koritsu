"""
chat — разговор с агентом об отчёте: `/api/projects/{id}/reports/{run_id}/chat`.

    GET    …/chat                       200  реплики разговора (viewer)
    POST   …/chat                       202  реплика человека → ход агента (editor)
    PATCH  …/chat/{message_id}          200  решения о правках реплики (editor)
    DELETE …/chat                       204  начать разговор заново (editor)

**Ход агента — обычное задание `agent`**, поставленное той же дверью, что и из
панели агента (`jobs.service.enqueue` с настройками): месячный лимит, потолок
общего ключа и цена вида проверяются ровно так же, и обойти их чатом нельзя.
Задание идёт в режиме правки (`propose: true`): агент ничего не пишет сам, а
предлагает значения, и человек принимает их маршрутом
`POST /api/projects/{id}/values/{key}/accept` по `job_id` реплики.

**История уезжает в модель из базы, а не от клиента.** Прежние реплики
собираются здесь, последние в пределах `ИСТОРИЯ_МАКС` знаков, и кладутся в
`payload.history`; текущие значения тегов модель видит сама — режим правки
кладёт их в промпт (`orchestrator.agent._edit_parts`). Выбранный блок едет
`payload.focus`.

**Итог хода переписывается в реплику при чтении.** Пока задание идёт, реплика
агента `pending`; первое чтение после его конца переносит текст, правки и
исход в строку чата. Так разговор переживает уборку старых заданий, и воркеру
не нужно знать про чат.

Коды отказа:

    unauthorized    401  вошедшего нет
    invalid_id      400  идентификатор не uuid4
    message_empty   400  пустая реплика
    task_too_long   400  реплика длиннее 15 000 знаков
    not_found       404  нет работы, отчёта или реплики
    forbidden       403  роли мало
    chat_busy       409  прошлый ход агента ещё идёт
    model_not_allowed 400  модель не из разрешённых на общем ключе
    limit_exhausted, shared_budget_exhausted  402 — как у всякого задания
"""
from __future__ import annotations

import datetime

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select

from orchestrator.reply import clean_reply

from ..db import SessionDep
from ..errors import ApiError, NOT_FOUND
from ..ids import check_id
from ..jobs import service as jobs
from ..jobs.models import CANCELLED as JOB_CANCELLED, DONE as JOB_DONE, Job
from ..jobs.registry import AGENT
from ..projects.reports import найти
from ..projects.routes import доступный
from ..runs.handlers.agent import (ЗАДАЧА_МАКС, ИСТОРИЯ_МАКС, ИСТОРИЯ_РЕПЛИК,
                                   ФОКУС_БЛОКОВ, ФОКУС_МАКС, TASK_TOO_LONG,
                                   _фокус)
from ..workspaces.deps import CurrentUser
from ..workspaces.service import EDITOR, VIEWER, iso
from .models import (ASSISTANT, CANCELLED, DONE, FAILED, PENDING, USER,
                     ReportChatMessage)

router = APIRouter(prefix="/projects/{project_id}/reports/{run_id}/chat",
                   tags=["projects"])

MESSAGE_EMPTY = "message_empty"
CHAT_BUSY = "chat_busy"

# Сколько реплик отдаёт чтение чата: разговор длиннее читают прокруткой в
# новом разговоре, а не страницами старого.
ПОКАЗАТЬ = 200


class FocusBlockIn(BaseModel):
    tag: str = Field(max_length=200, description="Tag key the block lives in.")
    block: str = Field(default="", max_length=200, description="Block id.")
    text: str = Field(max_length=ФОКУС_МАКС,
                      description="Markdown source of the block.")


class FocusIn(BaseModel):
    """One block (`tag`, `block`, `text`) or several (`blocks`)."""

    tag: str = Field(default="", max_length=200,
                     description="Tag key the block lives in.")
    block: str = Field(default="", max_length=200, description="Block id.")
    text: str = Field(default="", max_length=ФОКУС_МАКС,
                      description="Markdown source of the block.")
    blocks: list[FocusBlockIn] | None = Field(
        default=None, max_length=ФОКУС_БЛОКОВ,
        description=("Several selected blocks; the total text is capped "
                     "(blocks past the cap are dropped)."))


class MessageIn(BaseModel):
    text: str = Field(description="What the person asks the agent to do.")
    endpoint: str = Field(min_length=1, max_length=200,
                          description="Provider preset the agent runs on.")
    focus: FocusIn | None = Field(
        default=None, description="The block the person points at, if any.")
    max_steps: int | None = Field(default=None, ge=1, le=50)
    model: str | None = Field(
        default=None, max_length=128,
        description=("Model to answer with, from GET /api/models/chat. Only "
                     "on the service's shared key, and only one the "
                     "administrator allowed (else 400 model_not_allowed); "
                     "null means the default model. Ignored on your own "
                     "key."))


class DecisionsIn(BaseModel):
    decisions: dict[str, dict | None] = Field(
        description=("Tag key → {state, previous?, version?}; null removes "
                     "the decision."))


def _ответ(m: ReportChatMessage) -> str:
    """Текст реплики для показа и для модели.

    Реплика агента проходит ту же чистку, что итог прогона
    (`orchestrator.reply.clean_reply`): разговоры, записанные до неё, хранят
    и размышления, и куски промпта, а показывать их ответом нельзя. Чистка
    идемпотентна — свежая реплика от неё не меняется.
    """
    if m.role != ASSISTANT:
        return m.text or ""
    return clean_reply(m.text or "")[0]


def _карточка(m: ReportChatMessage) -> dict:
    return {"id": m.id, "role": m.role, "text": _ответ(m),
            "focus": m.focus, "job_id": m.job_id, "status": m.status,
            "result": m.result, "error": m.error,
            "decisions": m.decisions or {},
            "model": m.model or None,
            "created_at": iso(m.created_at)}


def _свести(s, m: ReportChatMessage) -> bool:
    """Перенести итог задания в реплику агента, если задание кончилось."""
    if m.status != PENDING or not m.job_id:
        return False
    задание = s.get(Job, m.job_id)
    if задание is None:
        m.status = FAILED
        m.error = {"code": "job_gone"}
        return True
    if not задание.terminal:
        return False
    итог = задание.result or {}
    m.text = str(итог.get("text") or "")
    m.result = {k: итог.get(k) for k in
                ("proposals", "outcome", "ok", "steps", "filled", "calls",
                 "reasoning", "trace")
                if k in итог}
    m.error = задание.error
    m.status = {JOB_DONE: DONE, JOB_CANCELLED: CANCELLED}.get(задание.status,
                                                              FAILED)
    # Какой моделью ответили — из учёта расхода задания: строку заводит
    # прогон, уже собравший endpoint (`runs/model.endpoint`), то есть там
    # записана модель, которая действительно отвечала, а не запрошенная.
    from ..runs.models import LlmUsage                      # noqa: PLC0415

    модель = s.scalar(select(LlmUsage.model).where(LlmUsage.job_id == задание.id))
    if модель:
        m.model = str(модель)
    return True


def _нить(s, project_id: str, report_id: str, user_id: str):
    return (select(ReportChatMessage)
            .where(ReportChatMessage.project_id == project_id,
                   ReportChatMessage.report_id == report_id,
                   ReportChatMessage.user_id == user_id))


def _реплики(s, project_id: str, report_id: str, user_id: str) -> list:
    строки = list(s.scalars(
        _нить(s, project_id, report_id, user_id)
        .order_by(ReportChatMessage.created_at.desc()).limit(ПОКАЗАТЬ)))
    строки.reverse()
    if any([_свести(s, m) for m in строки]):
        s.flush()
    return строки


def _о_правках(m: ReportChatMessage) -> str:
    """Короткая приписка к реплике агента: какие правки он предлагал и что с ними."""
    правки = (m.result or {}).get("proposals") or []
    if not правки:
        return ""
    решения = m.decisions or {}
    слова = {"accepted": "принята", "rejected": "отклонена", "undone": "отменена"}
    куски = []
    for п in правки:
        ключ = str((п or {}).get("key") or "")
        if ключ:
            состояние = (решения.get(ключ) or {}).get("state")
            куски.append(f"{ключ} ({слова.get(состояние, 'без решения')})")
    return ("\n[предложены правки тегов: " + ", ".join(куски) + "]"
            if куски else "")


def история(строки: list) -> list[dict]:
    """Прежние реплики для модели: последние, в пределах потолка знаков."""
    реплики = []
    for m in строки:
        if m.role == USER:
            текст = (m.text or "").strip()
        elif m.status == DONE:
            текст = (_ответ(m).strip() + _о_правках(m)).strip()
        else:
            continue
        if текст:
            реплики.append({"role": m.role, "text": текст[:ЗАДАЧА_МАКС]})
    реплики = реплики[-ИСТОРИЯ_РЕПЛИК:]
    итого, оставить = 0, []
    for r in reversed(реплики):
        итого += len(r["text"])
        if итого > ИСТОРИЯ_МАКС:
            break
        оставить.append(r)
    return list(reversed(оставить))


def _выбранная_модель(s, settings, user, тело: MessageIn) -> str | None:
    """Модель из реплики — проверенная, или `None` («по умолчанию»).

    Выбор есть только на общем ключе: на своём модель выбрана в настройках, и
    поле молча не действует. На общем — только из разрешённых владельцем
    (`400 model_not_allowed`); при старте прогона проверка повторяется.
    """
    if not (тело.model or "").strip():
        return None
    from ..keys import service as ключи                     # noqa: PLC0415
    from ..keys import shared_models as выбор               # noqa: PLC0415

    поставщик = (тело.endpoint or "").strip().lower()
    if поставщик not in ключи.model_providers():
        return None                 # откажет постановка: `unknown_provider`
    if ключи.source_of(settings, s, user.id, поставщик) != ключи.ОБЩИЙ:
        return None
    return выбор.проверить_выбор(s, поставщик, тело.model, where="body.model")


@router.get("", operation_id="list_report_chat",
            summary="The person's chat with the agent about this report",
            description=("Messages of the caller's own chat thread for this "
                         "report, oldest first. Finished agent turns carry "
                         "the agent's answer and its proposals. Viewer role."))
def список(project_id: str, run_id: str, s: SessionDep,
           user: CurrentUser) -> dict:
    p = доступный(s, user, project_id, VIEWER)
    запись = найти(s, p.id, run_id)
    строки = _реплики(s, p.id, запись.id, user.id)
    return {"messages": [_карточка(m) for m in строки]}


@router.post("", status_code=202, operation_id="send_report_chat_message",
             summary="Ask the agent something about this report",
             description=(
                 "Stores the person's message and starts an `agent` job in "
                 "propose mode with the earlier turns of the chat, the "
                 "current tag values and the focused block. Answers with "
                 "both messages and the job card; follow the job's events "
                 "stream for steps. `model` picks one of the models "
                 "allowed on the shared key (GET /api/models/chat). Editor "
                 "role. 400 message_empty, 400 task_too_long, "
                 "400 model_not_allowed, 402 limit_exhausted, "
                 "404 not_found, 409 chat_busy."))
def отправить(project_id: str, run_id: str, тело: MessageIn, request: Request,
              s: SessionDep, user: CurrentUser) -> dict:
    p = доступный(s, user, project_id, EDITOR)
    запись = найти(s, p.id, run_id)
    текст = (тело.text or "").strip()
    if not текст:
        raise ApiError(MESSAGE_EMPTY, "Message is empty", 400,
                       where="body.text")
    if len(текст) > ЗАДАЧА_МАКС:
        raise ApiError(TASK_TOO_LONG,
                       f"message must be at most {ЗАДАЧА_МАКС} characters", 400,
                       where="body.text")
    строки = _реплики(s, p.id, запись.id, user.id)
    if any(m.status == PENDING for m in строки):
        raise ApiError(CHAT_BUSY, "The agent is still answering", 409,
                       where="path.run_id")

    # Одна форма на хранение и на модель: та, что отдаёт обработчик задания
    # (`_фокус`), — с тем же потолком на все блоки вместе.
    фокус = (_фокус({"focus": тело.focus.model_dump(exclude_none=True)})
             if тело.focus else None)
    settings = request.app.state.settings
    модель = _выбранная_модель(s, settings, user, тело)
    payload = {"endpoint": тело.endpoint.strip(), "task": текст,
               "report": запись.id, "propose": True, "overwrite": False,
               "history": история(строки),
               "chat": True}
    if фокус:
        payload["focus"] = фокус
    if тело.max_steps:
        payload["max_steps"] = int(тело.max_steps)
    if модель:
        payload["model"] = модель
    задание = jobs.enqueue(s, user, AGENT, payload, project_id=p.id,
                           settings=settings)

    вопрос = ReportChatMessage(project_id=p.id, report_id=запись.id,
                               user_id=user.id, role=USER, text=текст,
                               focus=фокус, status=DONE, model=модель)
    s.add(вопрос)
    s.flush()
    ответ = ReportChatMessage(project_id=p.id, report_id=запись.id,
                              user_id=user.id, role=ASSISTANT, text="",
                              job_id=задание.id, status=PENDING)
    # Строго после вопроса: две строки одного запроса получили бы одно время,
    # и порядок разговора решал бы случай.
    ответ.created_at = вопрос.created_at + datetime.timedelta(microseconds=1)
    s.add(ответ)
    s.flush()
    return {"user": _карточка(вопрос), "assistant": _карточка(ответ),
            "job": jobs.карточка(задание)}


@router.patch("/{message_id}", operation_id="update_report_chat_message",
              summary="Remember what the person decided about proposals",
              description=("Stores accept/reject decisions for the proposals "
                           "of one agent message so they survive a reload. "
                           "Editor role. 404 not_found."))
def решить(project_id: str, run_id: str, message_id: str, тело: DecisionsIn,
           s: SessionDep, user: CurrentUser) -> dict:
    p = доступный(s, user, project_id, EDITOR)
    запись = найти(s, p.id, run_id)
    m = s.get(ReportChatMessage, check_id(message_id, where="path.message_id"))
    if (m is None or m.project_id != p.id or m.report_id != запись.id
            or m.user_id != user.id or m.role != ASSISTANT):
        raise ApiError(NOT_FOUND, "Message not found", 404,
                       where="path.message_id")
    решения = dict(m.decisions or {})
    for ключ, решение in list(тело.decisions.items())[:200]:
        ключ = str(ключ)[:200]
        if решение is None:
            решения.pop(ключ, None)
            continue
        состояние = str(решение.get("state") or "")
        if состояние not in ("accepted", "rejected", "undone"):
            continue
        чисто = {"state": состояние}
        for поле in ("previous", "version"):
            v = решение.get(поле)
            if поле in решение and (v is None or isinstance(v, int)):
                чисто[поле] = v
        решения[ключ] = чисто
    m.decisions = решения
    s.flush()
    return _карточка(m)


@router.delete("", status_code=204, operation_id="clear_report_chat",
               summary="Start the chat about this report over",
               description=("Deletes the caller's messages for this report. "
                            "A running agent turn is not cancelled. "
                            "Editor role."))
def очистить(project_id: str, run_id: str, s: SessionDep,
             user: CurrentUser) -> Response:
    p = доступный(s, user, project_id, EDITOR)
    запись = найти(s, p.id, run_id)
    s.execute(delete(ReportChatMessage).where(
        ReportChatMessage.project_id == p.id,
        ReportChatMessage.report_id == запись.id,
        ReportChatMessage.user_id == user.id))
    return Response(status_code=204)


__all__ = ["router", "история", "MESSAGE_EMPTY", "CHAT_BUSY"]
