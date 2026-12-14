"""
models — настоящий расход поставщика по заданиям и настройки службы в базе.

    llm_usage          одна строка на задание, звавшее модель: токены, деньги,
                       модель и чей ключ платил
    service_settings   «ключ → значение» для того, что владелец правит в
                       админке, а не в `.env` (сегодня — потолок общего ключа
                       по умолчанию)

    Зачем вторая бухгалтерия рядом с `jobs.spent_units`
    ---------------------------------------------------

`jobs.spent_units` — это плата человека **нам** во внутренних единицах, по
цене вида задания (`runs/limits.py`). Сколько прогон стоил **у поставщика**,
она не знает и знать не должна: на своём ключе человек платит поставщику сам.
На закрытом бета-тесте появился общий ключ службы, и за него платит владелец —
настоящими деньгами, по настоящим токенам. Отсюда эта таблица: сколько токенов
и долларов ушло на каждый прогон, какой моделью и чьим ключом.

    Почему отдельная таблица, а не колонки `jobs`
    ---------------------------------------------

Строки `jobs` живут недолго и уходят не по воле денег: срок хранения 90 дней с
последнего обращения, а с удалением проекта — каскадом. Расход общего ключа,
стёртый вместе с проектом, означал бы, что удалить проект — это способ
обнулить себе месячный потолок. Поэтому строка расхода ссылается на задание и
проект **без внешнего ключа** (`job_id`, `project_id` — просто строки) и уходит
только вместе с человеком (`user_id`, `CASCADE`): ушёл человек — считать его
потолок больше незачем.

    Деньги — целые микродоллары
    ---------------------------

`cost_micros` — миллионные доли доллара целым числом. Не `float`: сумма тысяч
дробных слагаемых в плавающей точке расходится с суммой поставщика в
последних знаках, и потолок «$5.00» срабатывал бы на $4.9999999. Микродоллар —
та же точность, до которой слой округляет цену вызова (`llm.usage.cost`, шесть
знаков), то есть ничего не теряется.

**Месяц — по `period_at`**, а это `jobs.created_at` задания. Тот же уговор, что
у внутренних единиц (`jobs.service.расход_за_месяц`): прогон, начатый 31-го и
кончившийся 1-го, не меняет месяц по ходу работы.
"""
from __future__ import annotations

import datetime

from sqlalchemy import (JSON, BigInteger, Boolean, DateTime, ForeignKey, Index,
                        Integer, String)
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base, Row, now
from ..ids import ID_LEN

SOURCE_MAX = 8          # `own`, `shared`
PROVIDER_MAX = 64       # как у `keys.models.PROVIDER_MAX`
MODEL_MAX = 128
KIND_MAX = 32           # как у `jobs.models.KIND_MAX`
SETTING_KEY_MAX = 64


class LlmUsage(Row):
    """Настоящий расход поставщика одним заданием. Растёт по вызову модели.

    Строку заводит прогон, доставший ключ (`runs.model.endpoint`), а каждый
    вызов модели прибавляет к ней свои токены и деньги одним `UPDATE …
    SET x = x + :n` (`runs.spend.прибавить`). Прибавлением, а не итогом в
    конце, потому что конца может не случиться: задание убивают по таймауту и
    теряют вместе с воркером, а токены оно к тому времени уже потратило.

    `input_tokens` — **все** входные токены, как их считает поставщик в
    `prompt_tokens`: и промахи кэша, и попадания. Попадания отдельно — в
    `cache_hit_tokens` (они стоят в десятки раз дешевле). Слой держит вход без
    кэша (`llm.Usage.input`), а здесь число то, которое человек сверит со
    счётом поставщика.
    """

    __tablename__ = "llm_usage"

    user_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("users.id", ondelete="CASCADE"))
    # Ссылки без внешних ключей — см. докстроку модуля.
    job_id: Mapped[str | None] = mapped_column(String(ID_LEN), default=None)
    project_id: Mapped[str | None] = mapped_column(String(ID_LEN), default=None)
    job_kind: Mapped[str] = mapped_column(String(KIND_MAX), default="")
    # Месяц расхода: `jobs.created_at` задания.
    period_at: Mapped[datetime.datetime] = mapped_column(
        DateTime(timezone=True), default=now)
    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX), default="")
    model: Mapped[str] = mapped_column(String(MODEL_MAX), default="")
    # `own` или `shared` — чей ключ платил (`keys.resolve_key_source`).
    key_source: Mapped[str] = mapped_column(String(SOURCE_MAX), default="")
    calls: Mapped[int] = mapped_column(Integer, default=0)
    # Вызовы, у которых счётчиков поставщика не было и токены оценены (В.3):
    # оборванный поток, брошенный ответ. Ноль — всё измерено.
    estimated_calls: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    cache_hit_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    output_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    cost_micros: Mapped[int] = mapped_column(BigInteger, default=0)
    # Вызовы, цена модели которых неизвестна. На своём ключе денег за них
    # здесь нет вовсе, на общем — они посчитаны по самой дорогой известной цене
    # поставщика (`spend.запасная_цена`), чтобы потолок не превращался в дыру.
    # Не ноль — повод завести цену (`KORITSU_LLM_PRICE_<ПРЕСЕТ>`).
    unpriced_calls: Mapped[int] = mapped_column(Integer, default=0)
    # Прогон остановлен потолком общего ключа посреди работы.
    budget_stopped: Mapped[bool] = mapped_column(Boolean, default=False)

    __table_args__ = (
        # Строка на задание одна: повторный захват потерянного задания
        # прибавляет к той же строке.
        Index("ux_llm_usage_job", "job_id", unique=True),
        # «Сколько этот человек потратил в этом месяце» — главный вопрос.
        Index("ix_llm_usage_user_period", "user_id", "period_at"),
        # «Сколько общего ключа ушло за месяц у всех».
        Index("ix_llm_usage_source_period", "key_source", "period_at"),
    )

    def to_dict(self) -> dict:
        """Строка наружу: себе и владельцу. Деньги — и микродолларами, и $."""
        return {
            "job_id": self.job_id,
            "project_id": self.project_id,
            "kind": self.job_kind,
            "period_at": self.period_at.isoformat() if self.period_at else None,
            "provider": self.provider,
            "model": self.model,
            "key_source": self.key_source,
            "calls": int(self.calls or 0),
            "estimated_calls": int(self.estimated_calls or 0),
            "unpriced_calls": int(self.unpriced_calls or 0),
            "input_tokens": int(self.input_tokens or 0),
            "cache_hit_tokens": int(self.cache_hit_tokens or 0),
            "output_tokens": int(self.output_tokens or 0),
            "cost_micros": int(self.cost_micros or 0),
            "cost_usd": round(int(self.cost_micros or 0) / 1_000_000, 6),
            "budget_stopped": bool(self.budget_stopped),
        }


class ServiceSetting(Base):
    """Настройка службы, которую владелец правит в админке. Ключ → JSON.

    Не `.env`, потому что меняется на ходу и человеком в браузере, а не
    выкатом. Не колонка где-нибудь, потому что принадлежит службе целиком, а не
    строке человека или ключа. Ключи перечислены там, где их читают (сегодня —
    `runs.spend.ПОТОЛОК_ПО_УМОЛЧАНИЮ`); свободных ключей извне сюда не пишется.
    """

    __tablename__ = "service_settings"

    key: Mapped[str] = mapped_column(String(SETTING_KEY_MAX), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime.datetime] = mapped_column(
        DateTime(timezone=True), default=now, onupdate=now)
    # Кто поменял последним. `SET NULL`: ушёл администратор — настройка
    # остаётся.
    updated_by: Mapped[str | None] = mapped_column(
        String(ID_LEN), ForeignKey("users.id", ondelete="SET NULL"),
        default=None)


__all__ = ["LlmUsage", "ServiceSetting", "SOURCE_MAX", "PROVIDER_MAX",
           "MODEL_MAX", "KIND_MAX", "SETTING_KEY_MAX"]
