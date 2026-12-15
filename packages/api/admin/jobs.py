"""
jobs — задания всех людей в админке: список, одно задание с событиями, отмена.

**Зачем отдельный список.** Вкладка «Очередь» отвечала на вопрос «жива ли
машина» и считала только ждущие и работающие задания — числами по видам. Как
только задание кончалось (а сборка отчёта кончается за секунды), оно пропадало
из админки совсем: владелец не видел ни прогонов агента, ни сборок, ни реплик
студии, ни упавших заданий с их ошибкой. Этот модуль отдаёт сами строки
`jobs` — любых состояний, с фильтрами, — и одно задание целиком.

**Что уходит наружу.** Карточка задания та же, что видит его владелец
(`jobs.service.карточка`), плюс кто, в какой работе, к какому отчёту, во что
обошлось у поставщика (`llm_usage`) и пришло ли оно из студии отчёта
(`report_chat_messages.job_id`). `payload` в списке не отдаётся вовсе (в нём у
реплики студии лежит вся история разговора), а в одном задании — с обрезанными
длинными строками: админке нужно понять, что просили, а не прочесть переписку.
"""
from __future__ import annotations

import datetime

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..db import now
from ..errors import NOT_FOUND, ApiError

СПИСОК_ПО_УМОЛЧАНИЮ = 100
СПИСОК_МАКСИМУМ = 500
СОБЫТИЙ_МАКСИМУМ = 1000

# Сколько знаков строки `payload` показывать в одном задании.
СТРОКА_PAYLOAD = 400
# Сколько элементов списка `payload` показывать (история реплик студии).
СПИСОК_PAYLOAD = 20


def _iso(момент) -> str | None:
    from ..workspaces.service import iso

    return iso(момент)


def _секунды(начало, конец) -> float | None:
    from ..accounts.service import в_utc

    н, к = в_utc(начало), в_utc(конец)
    if н is None:
        return None
    return round(((к or now()) - н).total_seconds(), 1)


def _обрезать(значение, глубина: int = 0):
    """`payload` без простыней: длинные строки и списки — укорочены."""
    if глубина > 4:
        return "…"
    if isinstance(значение, str):
        return значение if len(значение) <= СТРОКА_PAYLOAD \
            else значение[:СТРОКА_PAYLOAD] + f"… (+{len(значение) - СТРОКА_PAYLOAD})"
    if isinstance(значение, list):
        хвост = [f"… (+{len(значение) - СПИСОК_PAYLOAD})"] \
            if len(значение) > СПИСОК_PAYLOAD else []
        return [_обрезать(v, глубина + 1) for v in значение[:СПИСОК_PAYLOAD]] + хвост
    if isinstance(значение, dict):
        return {str(k): _обрезать(v, глубина + 1) for k, v in значение.items()}
    return значение


def _фильтр(запрос, *, status, kind, user_id, q, project_id, since_hours):
    from ..accounts.models import User
    from ..jobs.models import Job

    if status:
        запрос = запрос.where(Job.status.in_(status))
    if kind:
        запрос = запрос.where(Job.kind == kind)
    if user_id:
        запрос = запрос.where(Job.user_id == user_id)
    if project_id:
        запрос = запрос.where(Job.project_id == project_id)
    if since_hours:
        запрос = запрос.where(
            Job.created_at >= now() - datetime.timedelta(hours=int(since_hours)))
    if q and q.strip():
        образец = f"%{q.strip().lower()}%"
        кто = select(User.id).where(or_(func.lower(User.email).like(образец),
                                        func.lower(User.nickname).like(образец),
                                        User.id == q.strip()))
        запрос = запрос.where(or_(Job.user_id.in_(кто), Job.id == q.strip()))
    return запрос


def _обогатить(s: Session, задания: list) -> list[dict]:
    """Строки заданий с людьми, работами, отчётами, расходом и студией."""
    from ..accounts.models import User
    from ..chat.models import ReportChatMessage
    from ..jobs.service import карточка
    from ..projects.models import Project, ProjectRun
    from ..runs.models import LlmUsage

    ид = [j.id for j in задания]
    люди = {u.id: u for u in s.scalars(
        select(User).where(User.id.in_({j.user_id for j in задания})))} if ид else {}
    работы = {p.id: p for p in s.scalars(select(Project).where(
        Project.id.in_({j.project_id for j in задания if j.project_id})))} if ид else {}
    отчёты_ид = {str((j.payload or {}).get("report")) for j in задания
                 if isinstance(j.payload, dict) and (j.payload or {}).get("report")}
    отчёты = {r.id: r for r in s.scalars(
        select(ProjectRun).where(ProjectRun.id.in_(отчёты_ид)))} if отчёты_ид else {}
    расход = {u.job_id: u for u in s.scalars(
        select(LlmUsage).where(LlmUsage.job_id.in_(ид)))} if ид else {}
    студия = set(s.scalars(select(ReportChatMessage.job_id)
                           .where(ReportChatMessage.job_id.in_(ид)))) if ид else set()

    итог = []
    for j in задания:
        к = карточка(j)
        к.pop("payload", None)
        человек = люди.get(j.user_id)
        работа = работы.get(j.project_id) if j.project_id else None
        отчёт_ид = (j.payload or {}).get("report") if isinstance(j.payload, dict) else None
        отчёт = отчёты.get(str(отчёт_ид)) if отчёт_ид else None
        у = расход.get(j.id)
        к.update({
            "user": {"id": j.user_id,
                     "email": getattr(человек, "email", None),
                     "nickname": getattr(человек, "nickname", None)},
            "project_name": getattr(работа, "name", None),
            "project_module": getattr(работа, "module", None),
            "report_id": str(отчёт_ид) if отчёт_ид else None,
            "report_name": getattr(отчёт, "name", None),
            "studio": j.id in студия,
            "duration_s": _секунды(j.started_at, j.finished_at),
            "wait_s": _секунды(j.created_at, j.started_at or (
                None if j.status == "queued" else j.finished_at)),
            "attempt": int(j.attempt or 0),
            "worker_id": j.worker_id,
            "heartbeat_at": _iso(j.heartbeat_at),
            # Модель, которой шёл прогон (учёт расхода); без учёта — та, что
            # выбрали в чате студии, иначе пусто.
            "model": ((у.model if у is not None else None)
                      or (str((j.payload or {}).get("model") or "")
                          if isinstance(j.payload, dict) else "")
                      or None),
            "usage": None if у is None else {
                "provider": у.provider, "model": у.model,
                "key_source": у.key_source, "calls": int(у.calls or 0),
                "input_tokens": int(у.input_tokens or 0),
                "output_tokens": int(у.output_tokens or 0),
                "cost_micros": int(у.cost_micros or 0),
                "cost_usd": round(int(у.cost_micros or 0) / 1_000_000, 6),
                "budget_stopped": bool(у.budget_stopped)},
        })
        итог.append(к)
    return итог


def список(s: Session, *, status: list[str] | None = None,
           kind: str | None = None, user_id: str | None = None,
           q: str | None = None, project_id: str | None = None,
           since_hours: int | None = None,
           limit: int = СПИСОК_ПО_УМОЛЧАНИЮ) -> dict:
    """Задания всех людей, новые сверху, и сколько их в каждом состоянии.

    Счёт по состояниям — по тем же фильтрам, кроме самого состояния: чипы
    фильтра показывают, сколько будет, если нажать.
    """
    from ..jobs.models import STATUSES, Job

    условия = dict(kind=kind, user_id=user_id, q=q, project_id=project_id,
                   since_hours=since_hours)
    задания = list(s.scalars(_фильтр(select(Job), status=status, **условия)
                             .order_by(Job.created_at.desc())
                             .limit(max(1, min(int(limit), СПИСОК_МАКСИМУМ)))))
    счёт = {st: 0 for st in STATUSES}
    for st, n in s.execute(_фильтр(select(Job.status, func.count()), status=None,
                                   **условия).group_by(Job.status)):
        счёт[st] = int(n)
    виды = sorted(set(s.scalars(select(Job.kind).distinct())))
    return {"jobs": _обогатить(s, задания), "counts": счёт, "kinds": виды}


def найти(s: Session, job_id: str):
    from ..jobs.models import Job

    задание = s.get(Job, job_id)
    if задание is None:
        raise ApiError(NOT_FOUND, "Job not found", 404, where="path.job_id")
    return задание


def одно(s: Session, job_id: str) -> dict:
    """Одно задание: карточка, укороченный `payload` и события по порядку."""
    from ..jobs.service import карточка_события, события

    задание = найти(s, job_id)
    к = _обогатить(s, [задание])[0]
    к["payload"] = _обрезать(задание.payload or {})
    к["events"] = [{**карточка_события(e), "data": _обрезать(e.data or {})}
                   for e in события(s, задание.id, limit=СОБЫТИЙ_МАКСИМУМ)]
    return к


__all__ = ["список", "одно", "найти", "СПИСОК_ПО_УМОЛЧАНИЮ", "СПИСОК_МАКСИМУМ"]
