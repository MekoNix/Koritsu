"""
Реплики чата отчёта: `report_chat_messages`.

Разговор — по одному на человека и отчёт: студия отчёта похожа на чат с
моделью, и чужие реплики в нём были бы чужой перепиской. Ход агента — это
задание `agent` в режиме правки (`payload.propose`); реплика агента ссылается
на него `job_id` и до конца задания стоит `pending`. Итог задания (текст,
правки, исход) переписывается в реплику при чтении чата, потому что строки
`jobs` уходят по сроку хранения, а разговор должен остаться.

Внешнего ключа на `jobs` нет по той же причине; на проект, отчёт и человека —
есть, с каскадом: разговор об удалённом отчёте никому не нужен.
"""
from __future__ import annotations

from sqlalchemy import JSON, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Row
from ..ids import ID_LEN

ROLE_MAX = 16
MODEL_MAX = 128
STATUS_MAX = 16

USER = "user"
ASSISTANT = "assistant"

PENDING = "pending"
DONE = "done"
FAILED = "failed"
CANCELLED = "cancelled"


class ReportChatMessage(Row):
    """Одна реплика чата отчёта."""

    __tablename__ = "report_chat_messages"

    project_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("projects.id", ondelete="CASCADE"))
    report_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("project_runs.id", ondelete="CASCADE"))
    user_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("users.id", ondelete="CASCADE"))
    role: Mapped[str] = mapped_column(String(ROLE_MAX))
    text: Mapped[str] = mapped_column(Text, default="")
    # Блок, на который человек указал: {"tag", "block", "text"}.
    focus: Mapped[dict | None] = mapped_column(JSON, default=None)
    job_id: Mapped[str | None] = mapped_column(String(ID_LEN), default=None)
    status: Mapped[str] = mapped_column(String(STATUS_MAX), default=DONE)
    # Итог хода агента: proposals, outcome, ok, steps, filled.
    result: Mapped[dict | None] = mapped_column(JSON, default=None)
    error: Mapped[dict | None] = mapped_column(JSON, default=None)
    # Решения человека о правках: ключ тега → {"state", "previous", "version"}.
    decisions: Mapped[dict | None] = mapped_column(JSON, default=None)
    # Модель: у реплики агента — та, что действительно ответила (из учёта
    # расхода задания, `llm_usage.model`); у реплики человека — выбранная им
    # в чате или пусто («как по умолчанию»).
    model: Mapped[str | None] = mapped_column(String(MODEL_MAX), default=None)

    __table_args__ = (
        Index("ix_report_chat_thread", "report_id", "user_id", "created_at"),
        Index("ix_report_chat_project", "project_id"),
    )


__all__ = ["ReportChatMessage", "USER", "ASSISTANT", "PENDING", "DONE",
           "FAILED", "CANCELLED"]
