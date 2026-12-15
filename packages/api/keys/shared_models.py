"""
shared_models — какие модели общего ключа разрешены людям и почём они.

Общий ключ поставщика (`SharedKey`) платит за всех, у кого своего ключа нет.
До 2.0.0b7 модель у него была одна — `SharedKey.model`. Теперь владелец
заводит в админке список (`SharedModel`): какие модели разрешены, какая по
умолчанию, какая у каждой цена. Человек выбирает модель из этого списка
только в чате студии (`chat/routes.py`); остальные прогоны идут моделью по
умолчанию (`default_model`).

**Строк нет — всё как раньше.** Нет ни одной включённой строки поставщика —
разрешена ровно одна модель: `SharedKey.model`, а пусто — умолчание пресета.
Так обновлённая служба без единой настройки работает, как работала
(`разрешённые`).

**Выбор проверяется дважды**: при постановке реплики (`проверить_выбор`,
`400 model_not_allowed`) и при старте прогона (`runs/model.endpoint`): между
ними задание лежит в очереди, и владелец мог модель выключить.

**Цена строки сильнее пресета и `.env`** — по полю (`цены`). Пусто — как
было: пресет, `KORITSU_LLM_PRICE_<ПРЕСЕТ>`, а на общем ключе без цены вовсе —
`spend.запасная_цена`. Цена, заданная строкой, плоская: часов пик у неё нет,
так же как у цены из `.env`.

**Человеку — ни ключа, ни цены.** Наружу из этого модуля для людей уходят
только `model`, `label`, `is_default` (`выбор_для_чата`); цены и всё прочее —
только в админку (`карточка`).
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

import llm

from ..db import now
from ..errors import NOT_FOUND, VALIDATION_FAILED, ApiError
from .models import LABEL_MAX, MODEL_MAX, SharedModel

MODEL_NOT_ALLOWED = "model_not_allowed"
MODEL_EXISTS = "model_exists"

ЦЕНОВЫЕ_ПОЛЯ = ("input_per_mtok", "cache_read_per_mtok", "output_per_mtok")


# ── чтение ───────────────────────────────────────────────────────────────────

def строки(s: Session, provider: str | None = None, *,
           только_включённые: bool = False) -> list[SharedModel]:
    """Строки моделей, по поставщику и `position`. Без фильтра — все."""
    запрос = select(SharedModel)
    if provider is not None:
        запрос = запрос.where(SharedModel.provider == provider)
    if только_включённые:
        запрос = запрос.where(SharedModel.enabled.is_(True))
    return list(s.scalars(запрос.order_by(SharedModel.provider,
                                          SharedModel.position,
                                          SharedModel.created_at)))


def строка_модели(s: Session, provider: str, model: str) -> SharedModel | None:
    """Строка этой модели поставщика (включённая или нет) или `None`."""
    return s.scalar(select(SharedModel).where(
        SharedModel.provider == provider, SharedModel.model == model))


def модель_пресета(provider: str) -> str:
    """Имя модели, которое пресет берёт сам, когда модель не выбрана."""
    try:
        return str(llm.presets.make(provider).model or "")
    except KeyError:
        return ""


def _прежняя(s: Session, provider: str) -> str:
    """Модель общего ключа по-старому: `SharedKey.model`, пусто — пресета."""
    from .service import shared_row                         # noqa: PLC0415

    ключ = shared_row(s, provider)
    return ((ключ.model or "") if ключ is not None else "") or модель_пресета(provider)


def разрешённые(s: Session, provider: str) -> tuple[list[dict], str]:
    """Что разрешено на общем ключе поставщика: `(список, умолчание)`.

    Элемент списка — `{"model", "label", "is_default"}`. Включённых строк нет —
    список из одной прежней модели (`_прежняя`), она же и умолчание.
    Умолчание при строках — помеченная `is_default`, а нет такой среди
    включённых — первая по порядку: выключили умолчание, и прогоны не должны
    остаться без модели.
    """
    включённые = строки(s, provider, только_включённые=True)
    if not включённые:
        прежняя = _прежняя(s, provider)
        if not прежняя:
            return [], ""
        return [{"model": прежняя, "label": "", "is_default": True}], прежняя
    умолчание = next((r.model for r in включённые if r.is_default),
                     включённые[0].model)
    return ([{"model": r.model, "label": r.label or "",
              "is_default": r.model == умолчание} for r in включённые],
            умолчание)


def default_model(s: Session, provider: str) -> str:
    """Модель общего ключа для прогона без выбора. Пусто — умолчание пресета.

    Без строк — ровно `SharedKey.model` (в том числе пустая строка): прогон
    тогда собирается так же, как до появления таблицы.
    """
    if not строки(s, provider, только_включённые=True):
        from .service import shared_row                     # noqa: PLC0415

        ключ = shared_row(s, provider)
        return (ключ.model or "") if ключ is not None else ""
    return разрешённые(s, provider)[1]


def проверить_выбор(s: Session, provider: str, model: str | None, *,
                    where: str = "body.model") -> str:
    """Выбранная модель общего ключа или `400 model_not_allowed`.

    `None` или пусто — умолчание (`default_model`). Имя сверяется со списком
    разрешённых: человек не выбирает модель, которой владелец не разрешал, —
    за общий ключ платит не он.
    """
    имя = (model or "").strip()
    if not имя:
        return default_model(s, provider)
    список, _ = разрешённые(s, provider)
    if имя not in {м["model"] for м in список}:
        raise ApiError(MODEL_NOT_ALLOWED,
                       f"Model '{имя[:MODEL_MAX]}' is not allowed on the "
                       f"shared key of '{provider}'", 400, where=where)
    return имя


# ── цены ─────────────────────────────────────────────────────────────────────

def _словарь(цены) -> dict | None:
    """`llm.Prices` → три поля или `None`, если входа и выхода нет."""
    if цены is None or not цены.filled():
        return None
    return {поле: getattr(цены, поле) for поле in ЦЕНОВЫЕ_ПОЛЯ}


def цены_пресета(provider: str, model: str):
    """Цены, которые знает пресет для этой модели. Незнакомая — пустые."""
    try:
        spec = (llm.presets.make(provider, model=model) if model
                else llm.presets.make(provider))
    except KeyError:
        return llm.Prices()
    return spec.prices or llm.Prices()


def цены(settings, provider: str, model: str, базовые, *,
         строка: SharedModel | None = None):
    """Цены прогона: пресет → `.env` → строка админки. Последнее слово — строке.

    `базовые` — цены пресета для модели (`spec.prices`). Цена из `.env`
    заменяет их целиком, как и раньше (`runs/model.endpoint`). Строка
    `shared_models` этой модели перекрывает по полю: заданное — её, пустое —
    из того, что было. Итог со строкой плоский, без часов пик.
    """
    итог = базовые if базовые is not None else llm.Prices()
    из_env = settings.llm_price(provider) if settings is not None else None
    if из_env:
        вход, кэш, выход = (float(x) for x in из_env)
        итог = llm.Prices(input_per_mtok=вход, cache_read_per_mtok=кэш,
                          output_per_mtok=выход)
    if строка is not None and строка.prices() is not None:
        поля = {поле: (getattr(строка, поле) if getattr(строка, поле) is not None
                       else getattr(итог, поле))
                for поле in ЦЕНОВЫЕ_ПОЛЯ}
        итог = llm.Prices(**поля,
                          cache_write_per_mtok=итог.cache_write_per_mtok)
    return итог


def действующие_цены(settings, строка: SharedModel) -> dict | None:
    """Цены, которыми будет посчитан прогон этой моделью. Для админки."""
    return _словарь(цены(settings, строка.provider, строка.model,
                         цены_пресета(строка.provider, строка.model),
                         строка=строка))


def известные() -> list[dict]:
    """Модели, которые знают пресеты, с их ценами — подсказка в админке."""
    from .service import model_providers                    # noqa: PLC0415

    итог = []
    for поставщик in model_providers():
        имена = [модель_пресета(поставщик)]
        if поставщик == "deepseek":
            имена += list(llm.presets.DEEPSEEK_ЦЕНЫ)
        elif поставщик == "openrouter":
            имена += list(getattr(llm.presets, "OPENROUTER_МОДЕЛИ", {}))
        видели = set()
        for имя in имена:
            if not имя or имя in видели:
                continue
            видели.add(имя)
            итог.append({"provider": поставщик, "model": имя,
                         "prices": _словарь(цены_пресета(поставщик, имя))})
    return итог


# ── запись: только админка ───────────────────────────────────────────────────

def карточка(settings, строка: SharedModel) -> dict:
    """Строка для админки. Ключа здесь нет — его нет и в строке."""
    return {"id": строка.id, "provider": строка.provider,
            "model": строка.model, "label": строка.label or "",
            "input_per_mtok": строка.input_per_mtok,
            "cache_read_per_mtok": строка.cache_read_per_mtok,
            "output_per_mtok": строка.output_per_mtok,
            "effective_prices": действующие_цены(settings, строка),
            "enabled": bool(строка.enabled),
            "is_default": bool(строка.is_default),
            "position": int(строка.position or 0)}


def _снять_умолчание(s: Session, строка: SharedModel) -> None:
    """Умолчание поставщика одно: у остальных строк флаг снимается."""
    for другая in строки(s, строка.provider):
        if другая.id != строка.id and другая.is_default:
            другая.is_default = False
            другая.updated_at = now()


def _имя_модели(model: str | None, *, where: str = "body.model") -> str:
    имя = (model or "").strip()
    if not имя or len(имя) > MODEL_MAX:
        raise ApiError(VALIDATION_FAILED,
                       f"model must be 1 to {MODEL_MAX} characters", 400,
                       where=where)
    return имя


def _цена(значение, поле: str):
    if значение is None:
        return None
    число = float(значение)
    if число < 0 or число != число or число > 1_000_000:
        raise ApiError(VALIDATION_FAILED, f"{поле} must be 0 or more", 400,
                       where=f"body.{поле}")
    return число


def завести(s: Session, поля: dict) -> SharedModel:
    """Новая строка модели. Та же модель поставщика уже есть — `409 model_exists`."""
    from .service import check_shared_provider             # noqa: PLC0415

    поставщик = check_shared_provider(поля.get("provider") or "",
                                      where="body.provider")
    имя = _имя_модели(поля.get("model"))
    if строка_модели(s, поставщик, имя) is not None:
        raise ApiError(MODEL_EXISTS,
                       f"Model '{имя}' is already listed for '{поставщик}'",
                       409, where="body.model")
    последняя = s.scalar(select(func.max(SharedModel.position))
                         .where(SharedModel.provider == поставщик))
    строка = SharedModel(
        provider=поставщик, model=имя,
        label=str(поля.get("label") or "").strip()[:LABEL_MAX],
        enabled=True if поля.get("enabled") is None else bool(поля["enabled"]),
        is_default=bool(поля.get("is_default")),
        position=(int(последняя) + 1) if последняя is not None else 0,
        **{поле: _цена(поля.get(поле), поле) for поле in ЦЕНОВЫЕ_ПОЛЯ})
    s.add(строка)
    s.flush()
    if строка.is_default:
        _снять_умолчание(s, строка)
        s.flush()
    return строка


def найти(s: Session, model_id: str) -> SharedModel:
    from ..ids import check_id                              # noqa: PLC0415

    строка = s.get(SharedModel, check_id(model_id, where="path.model_id"))
    if строка is None:
        raise ApiError(NOT_FOUND, "Shared model not found", 404,
                       where="path.model_id")
    return строка


def поправить(s: Session, строка: SharedModel, поля: dict) -> SharedModel:
    """Правка строки: только присланные поля. `null` у цены — «как пресет»."""
    from .service import check_shared_provider             # noqa: PLC0415

    поставщик = строка.provider
    if "provider" in поля and поля["provider"] is not None:
        поставщик = check_shared_provider(поля["provider"], where="body.provider")
    имя = строка.model
    if "model" in поля and поля["model"] is not None:
        имя = _имя_модели(поля["model"])
    if (поставщик, имя) != (строка.provider, строка.model):
        занята = строка_модели(s, поставщик, имя)
        if занята is not None and занята.id != строка.id:
            raise ApiError(MODEL_EXISTS,
                           f"Model '{имя}' is already listed for '{поставщик}'",
                           409, where="body.model")
        строка.provider, строка.model = поставщик, имя
    if "label" in поля:
        строка.label = str(поля["label"] or "").strip()[:LABEL_MAX]
    for поле in ЦЕНОВЫЕ_ПОЛЯ:
        if поле in поля:
            setattr(строка, поле, _цена(поля[поле], поле))
    if "enabled" in поля and поля["enabled"] is not None:
        строка.enabled = bool(поля["enabled"])
    if "is_default" in поля and поля["is_default"] is not None:
        строка.is_default = bool(поля["is_default"])
    if "position" in поля and поля["position"] is not None:
        строка.position = int(поля["position"])
    строка.updated_at = now()
    s.flush()
    if строка.is_default:
        _снять_умолчание(s, строка)
        s.flush()
    return строка


def удалить(s: Session, строка: SharedModel) -> None:
    s.delete(строка)
    s.flush()


__all__ = ["MODEL_NOT_ALLOWED", "MODEL_EXISTS", "строки", "строка_модели",
           "разрешённые", "default_model", "проверить_выбор", "цены",
           "цены_пресета", "действующие_цены", "известные", "карточка",
           "завести", "найти", "поправить", "удалить", "модель_пресета"]
