"""
models — таблицы ключей моделей: свои ключи людей и общие ключи службы.

Таблиц две: `model_keys` (ключ человека) и `shared_keys` (общий ключ службы,
заводит владелец в админке, `SharedKey` ниже). Почти всё, что написано ниже про
первую, верно и для второй; отличия перечислены в докстроке `SharedKey`.

Первая таблица — `model_keys`. Строка — «этот человек дал нам этот ключ вот для
этого поставщика», и главное её свойство в том, чего в ней нет: **самого ключа**.
На диске лежит шифртекст (`crypto.py`) и четыре последних знака для человека;
всё остальное — `provider`, кто и когда — открыто и нужно, чтобы показать список
и найти нужный ключ, не расшифровывая ни одного.

**Выбранная модель — столбец `model`.** Пресет `llm` говорит, с кем
разговаривать; модель — какой именно. Пусто означает умолчание пресета.

**Отзыв, а не удаление.** `revoked_at` вместо `DELETE`, потому что отозванный
ключ — это событие безопасности («ключ утёк, я его сменил»), и запись о нём
переживает саму строку. Расшифровка отозванного не делается никогда
(`service.secret_for` его не видит), так что оставшийся шифртекст не работает, а
рассказывает: тогда-то был заведён, тогда-то отозван.

**Внешний ключ на `users.id` с `ON DELETE CASCADE`.** Пока таблицы писались
параллельно, его здесь намеренно не было: таблицу `users` заводит другая
миграция, и объявленный отсюда `ForeignKey` означал бы, что две миграции
требуют друг друга. После слияния ветвей ключ поставлен (миграция
`c3a71f0d94e6_model_keys_user_fk`), и поставлен он не для порядка: при удалении
аккаунта удаляется всё, что с ним связано, а без каскада
шифртексты ушедшего человека остались бы лежать на томе навсегда — строками, до
которых уже никому не добраться, потому что владельца больше нет.
"""
from __future__ import annotations

import datetime

from sqlalchemy import (Boolean, DateTime, Float, ForeignKey, Index, Integer,
                        String, UniqueConstraint, text)
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Row
from ..ids import ID_LEN

# Длина имени поставщика: это имя пресета `llm.presets`, а не свободный текст.
PROVIDER_MAX = 64

# Имя модели у поставщика: `claude-opus-5`, `google/gemini-2.5-flash-lite`.
# Сто двадцать восемь знаков — с запасом: у OpenRouter имя составное
# («поставщик/модель»), и оно самое длинное из встречающихся.
MODEL_MAX = 128

# Шифртекст Fernet на ключе поставщика: base64 от «версия + метка времени +
# IV + шифр + HMAC». Для ключей длиной в сотню знаков это сотни байт; 1024 — с
# запасом на длинные ключи и на смену схемы шифрования.
CIPHERTEXT_MAX = 1024


class ModelKey(Row):
    """Ключ поставщика, принадлежащий человеку.

    `id`, `created_at`, `updated_at` — от `Row` (uuid4 наружу, `ids.py`).
    """

    __tablename__ = "model_keys"

    # Без `index=True`: индекс по паре ниже начинается с этого же столбца, и
    # второй, по одному, SQLite не использовал бы никогда — только писал бы.
    # `CASCADE`: удалили аккаунт, значит и ключей его нет.
    user_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("users.id", ondelete="CASCADE"))

    # Имя пресета из `llm.presets` (deepseek, anthropic, openrouter), а не имя
    # компании: ключ привязан к endpoint'у, а у одной компании их бывает
    # несколько. Список закрыт и проверяется в `service.PROVIDERS`.
    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX))

    # Шифртекст с версией схемы впереди (`v1:…`). Читается только
    # `crypto.расшифровать`, и только из `service.secret_for`.
    ciphertext: Mapped[str] = mapped_column(String(CIPHERTEXT_MAX))

    # Последние четыре знака — единственное, что видит человек.
    last4: Mapped[str] = mapped_column(String(8), default="")

    # Выбранная модель поставщика. Пусто — умолчание пресета (`llm.presets`),
    # то есть ровно то, что работало до появления выбора.
    #
    # Рядом с ключом, а не отдельной таблицей: ключ — условие работы поставщика,
    # и модель без ключа применить некуда. Отзыв ключа уносит и выбор, и это
    # правильно: поставщика больше нет.
    model: Mapped[str] = mapped_column(String(MODEL_MAX), default="",
                                       server_default="")

    revoked_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), default=None)

    # Искать всегда одинаково: «живой ключ этого человека для этого
    # поставщика». Индекс по паре, а не два по одному, потому что запрос один.
    __table_args__ = (
        Index("ix_model_keys_user_provider", "user_id", "provider"),
    )

    @property
    def active(self) -> bool:
        return self.revoked_at is None

    def to_dict(self) -> dict:
        """Наружу. Ни `ciphertext`, ни `user_id`: первое — секрет, второе клиент
        и так про себя знает, а в чужом ответе ему делать нечего."""
        return {
            "id": self.id,
            "provider": self.provider,
            "last4": self.last4,
            "model": self.model or "",
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "revoked_at": self.revoked_at.isoformat() if self.revoked_at else None,
        }


class SharedKey(Row):
    """Общий ключ службы по одному поставщику. Заводит его владелец в админке.

    Строка — «служба платит за этого поставщика вот этим ключом и вот этой
    моделью» для всех, у кого своего ключа этого поставщика нет. Устроена она
    как `ModelKey` намеренно: тот же шифртекст тем же секретом (`crypto.py`),
    те же четыре знака наружу, тот же отзыв вместо удаления. Отличий три:

    * **хозяина у строки нет** — она принадлежит службе, а не человеку; вместо
      `user_id` стоит `created_by`, кто из владельцев её завёл. Внешний ключ
      с `SET NULL`, а не с каскадом: ушёл из службы администратор — общий ключ
      не обязан уходить вместе с ним, служба продолжает на нём работать;
    * **живая строка по поставщику одна** — это держит частичный уникальный
      индекс по `provider` среди неотозванных, а не только код: «какой из двух
      общих ключей сейчас платит» — вопрос, у которого не должно быть шанса
      появиться;
    * **модель обязательна по смыслу, но пуста законно** — пусто означает
      умолчание пресета, ровно как у своего ключа. Выбирает её владелец, и
      человек, работающий на общем ключе, своей модели не выбирает: модель —
      свойство ключа, а ключ не его.
    """

    __tablename__ = "shared_keys"

    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX))

    # Тот же формат, что у `ModelKey.ciphertext`: `v1:` и токен Fernet.
    # Читается только `service._расшифровать`.
    ciphertext: Mapped[str] = mapped_column(String(CIPHERTEXT_MAX))

    last4: Mapped[str] = mapped_column(String(8), default="")

    model: Mapped[str] = mapped_column(String(MODEL_MAX), default="",
                                       server_default="")

    # Кто завёл. Необязателен: при удалении аккаунта администратора строка
    # остаётся, а ссылка обнуляется (`SET NULL`).
    created_by: Mapped[str | None] = mapped_column(
        String(ID_LEN), ForeignKey("users.id", ondelete="SET NULL"),
        default=None)

    revoked_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), default=None)

    __table_args__ = (
        # Живой общий ключ по поставщику — один. Частичный индекс понимают и
        # SQLite, и PostgreSQL; отозванные строки в нём не участвуют, поэтому
        # история отзывов копится без ограничений.
        Index("ux_shared_keys_live_provider", "provider", unique=True,
              sqlite_where=text("revoked_at IS NULL"),
              postgresql_where=text("revoked_at IS NULL")),
    )

    @property
    def active(self) -> bool:
        return self.revoked_at is None

    def to_dict(self, created_by_email: str | None = None) -> dict:
        """Наружу — только в админку. Ни шифртекста, ни, тем более, ключа.

        Почта того, кто завёл, приходит аргументом: строка про людей не знает,
        а маршрут админки знает и подставляет её одним запросом на список.
        """
        return {
            "id": self.id,
            "provider": self.provider,
            "last4": self.last4,
            "model": self.model or "",
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
            "created_by": self.created_by,
            "created_by_email": created_by_email,
        }


# Подпись модели в админке и в выборе чата: «Быстрая», «Pro — для длинных».
LABEL_MAX = 128


class SharedModel(Row):
    """Модель, которую владелец разрешил людям на общем ключе поставщика.

    Строка — «на общем ключе `provider` можно работать моделью `model`, вот её
    цена». Список таких строк по поставщику — это выбор, который человек видит
    в чате студии (`GET /api/models/chat`); строка с `is_default` — то, чем идёт
    всякий прогон, где выбора не было (сборка отчёта, карточки, доска, чат без
    выбора).

    **Строк нет — всё как до появления таблицы.** Нет ни одной включённой
    строки поставщика — модель общего ключа берётся из `SharedKey.model`
    (пусто — умолчание пресета), и выбор из одной этой модели и состоит
    (`keys.service.shared_choice`). Так служба, обновлённая без настройки,
    работает ровно как работала.

    **Цена — по полю, и пусто законно.** `None` — «как знает пресет или
    `KORITSU_LLM_PRICE_<ПРЕСЕТ>`»; заданное число сильнее обоих. Владелец
    чинит здесь учёт модели, цен которой пресет не знает, не трогая `.env`.

    **Умолчание по поставщику одно** — держит это код (`set_shared_model`
    снимает флаг с остальных), а не индекс: частичный уникальный индекс по
    булеву полю SQLite понимает, но правка «поставить умолчание другой» тогда
    требовала бы двух шагов в строгом порядке, а выигрыша нет — пишет сюда
    один владелец.

    Ключа здесь нет и быть не может: ключ — на `SharedKey`, модель — здесь.
    Наружу, кроме админки, уезжают только `model`, `label` и `is_default`.
    """

    __tablename__ = "shared_models"

    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX))
    model: Mapped[str] = mapped_column(String(MODEL_MAX))
    label: Mapped[str] = mapped_column(String(LABEL_MAX), default="",
                                       server_default="")
    # USD за миллион токенов; `None` — цена пресета (или `.env`).
    input_per_mtok: Mapped[float | None] = mapped_column(Float, default=None)
    cache_read_per_mtok: Mapped[float | None] = mapped_column(Float,
                                                              default=None)
    output_per_mtok: Mapped[float | None] = mapped_column(Float, default=None)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    # Порядок в списке выбора: меньше — выше.
    position: Mapped[int] = mapped_column(Integer, default=0)

    __table_args__ = (
        UniqueConstraint("provider", "model",
                         name="uq_shared_models_provider_model"),
    )

    def prices(self) -> dict | None:
        """Цены строки как записаны: три поля или `None`, если не задано ни одно."""
        поля = {"input_per_mtok": self.input_per_mtok,
                "cache_read_per_mtok": self.cache_read_per_mtok,
                "output_per_mtok": self.output_per_mtok}
        return поля if any(v is not None for v in поля.values()) else None


__all__ = ["ModelKey", "SharedKey", "SharedModel", "PROVIDER_MAX",
           "CIPHERTEXT_MAX", "MODEL_MAX", "LABEL_MAX"]
