"""
spend — настоящий расход поставщика в долларах и потолок общего ключа.

На закрытом бета-тесте прогоны людей без своего ключа идут на общем ключе
службы (`keys.resolve_key_source` → `shared`), и платит за них владелец —
деньгами, у поставщика. Отсюда две задачи, и обе здесь:

1. **учёт**: сколько токенов и долларов ушло на каждое задание, какой моделью
   и чьим ключом (таблица `llm_usage`, `runs/models.py`). Пишется на каждый
   вызов модели, своим ключом человек платит или общим: расход по своему
   ключу показывается, но потолком не ограничивается;
2. **потолок общего ключа**: сколько долларов в календарный месяц человек
   может потратить на общем ключе. Личный — `users.limits["shared_usd_monthly"]`
   из карточки в админке; не поставлен — общий по умолчанию
   (`service_settings["shared_budget_default"]`, правится в админке, на
   новой базе — ноль). **Ноль — общего ключа у человека нет**: прогон на нём
   не начнётся, свой ключ работает как всегда.

    Где стоит потолок
    -----------------

Три рубежа, как у месячных единиц (`runs/limits.py`), и по той же причине:
между постановкой и стартом задание лежит в очереди, а между стартом и
концом прогон агента делает десятки вызовов.

* **постановка** (`jobs.service.enqueue` → `проверить_перед_постановкой`):
  задание с `payload.endpoint`, которое пойдёт на общем ключе, при
  исчерпанном потолке в очередь не ложится — `402 shared_budget_exhausted`;
* **старт прогона** (`runs.model.endpoint`): то же, но уже по ключу, который
  прогон действительно взял, — пока задание ждало, сосед по аккаунту мог
  доесть остаток, а владелец — отозвать личный потолок;
* **каждый вызов модели** (`Счётчик.before`): наблюдатель на endpoint'е
  задания (`llm.observe`) перед каждым вызовом спрашивает базу, сколько
  потрачено, и при `потрачено >= потолок` отказывает вызову ошибкой слоя
  `limit_exceeded`. Прогон кончается тем исходом, каким его обработчик
  кончает обрыв (закрытое сохранено), а наружу задание уходит кодом
  `shared_budget_exhausted` (`jobs/child.позвать`).

Почему не `llm.Limits.max_units` петли. Он есть только у петли инструментов,
считается в приведённых единицах, а не в деньгах, и достаётся прогону только
если оркестратор его передал — а оркестраторов у нас пять. Наблюдатель стоит
в той точке слоя, мимо которой не проходит ни один вызов (`Backend.stream`),
считает в долларах по общей сумме человека (а не по одному прогону — два
задания одного человека делят один остаток) и не требует ничего от
вызывающих.

**Перебор — не больше одного вызова на прогон.** Вызов, начатый при остатке в
цент, доработает и может стоить больше цента: обрывать ответ посреди потока —
это заплатить за половину ответа и выбросить его. У DeepSeek один вызов — это
доли цента, поэтому так и оставлено, а не оценкой «хватит ли на этот вызов»:
оценка выхода у слоя — потолок `max_tokens`, и она отказывала бы вызовам,
которые на деле укладываются.
"""
from __future__ import annotations

import datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..db import now
from ..errors import ApiError
from ..log import беды
from .models import LlmUsage, ServiceSetting

SHARED_BUDGET_EXHAUSTED = "shared_budget_exhausted"
INVALID_VALUE = "invalid_value"

ОБЩИЙ = "shared"
СВОЙ = "own"

# Ключ личного потолка в `users.limits` — доллары в месяц, числом.
ЛИЧНЫЙ_ПОТОЛОК = "shared_usd_monthly"
# Ключ потолка по умолчанию в `service_settings`; значение — `{"usd": x}`.
ПОТОЛОК_ПО_УМОЛЧАНИЮ = "shared_budget_default"

МИЛЛИОН = 1_000_000
# Потолок сверху на ввод владельца: тысяча долларов в месяц на человека на
# бета-тесте — это опечатка в лишнем нуле, а не решение.
ПОТОЛОК_МАКС_USD = 100_000


# ── деньги ───────────────────────────────────────────────────────────────────

def микро(доллары) -> int:
    """Доллары (число или строка) → целые микродоллары. Через `Decimal`.

    Через десятичную, а не `float * 1e6`: `0.29 * 1_000_000` в плавающей
    точке — `289999.99999999994`, и потолок «$0.29» стал бы на микродоллар
    меньше того, что владелец ввёл.
    """
    return int((Decimal(str(доллары)) * МИЛЛИОН).to_integral_value())


def доллары(микродоллары: int | None) -> float:
    """Микродоллары → доллары для ответа наружу (шесть знаков, как у слоя)."""
    return round(int(микродоллары or 0) / МИЛЛИОН, 6)


def словами(микродоллары: int) -> str:
    """`$0.000533`, `$5`, `$2.5` — для текста отказа: без лишних нулей, но и
    без округления копеек до нуля (потолок «$0.0005» не должен читаться «$0.00»)."""
    текст = f"{int(микродоллары) / МИЛЛИОН:.6f}".rstrip("0").rstrip(".")
    return f"${текст or '0'}"


def _разобрать_доллары(значение, *, where: str) -> int:
    """Ввод владельца → микродоллары или `400 invalid_value`."""
    if isinstance(значение, bool):
        значение = None                                     # True — не число
    try:
        число = Decimal(str(значение))
    except (InvalidOperation, ValueError):
        число = None
    if число is None or not число.is_finite() or число < 0 \
            or число > ПОТОЛОК_МАКС_USD:
        raise ApiError(INVALID_VALUE,
                       f"A monthly cap is a number of dollars from 0 to "
                       f"{ПОТОЛОК_МАКС_USD}", 400, where=where)
    return микро(число)


# ── потолок ──────────────────────────────────────────────────────────────────

def потолок_по_умолчанию(s: Session) -> int:
    """Потолок общего ключа по умолчанию, микродолларами. Нет строки — ноль.

    Ноль на новой базе — решение, а не забывчивость: общий ключ оплачивает
    владелец, и пока он не сказал, сколько готов платить за человека, платить
    не за кого.
    """
    строка = s.get(ServiceSetting, ПОТОЛОК_ПО_УМОЛЧАНИЮ)
    if строка is None or not isinstance(строка.value, dict):
        return 0
    try:
        return микро(строка.value.get("usd") or 0)
    except (InvalidOperation, ValueError):
        беды.warning("service_settings[%s] не число: %r", ПОТОЛОК_ПО_УМОЛЧАНИЮ,
                     строка.value)
        return 0


def поставить_потолок_по_умолчанию(s: Session, usd, *,
                                   by: str | None = None) -> int:
    """Поставить потолок по умолчанию. → микродоллары. Мусор — `400`."""
    микродоллары = _разобрать_доллары(usd, where="body.default_cap_usd")
    строка = s.get(ServiceSetting, ПОТОЛОК_ПО_УМОЛЧАНИЮ)
    значение = {"usd": str(Decimal(микродоллары) / МИЛЛИОН)}
    if строка is None:
        s.add(ServiceSetting(key=ПОТОЛОК_ПО_УМОЛЧАНИЮ, value=значение,
                             updated_by=by, updated_at=now()))
    else:
        строка.value = значение
        строка.updated_by = by
        строка.updated_at = now()
    s.flush()
    return микродоллары


def проверить_личные(limits: dict | None) -> dict | None:
    """Мешок `users.limits` из админки: личный потолок общего ключа годен?

    Остальные ключи мешка не трогаются — их читают свои хозяева. Пустая строка
    и `null` значат «личного нет, берётся умолчание», и ключ тогда снимается,
    а не хранится пустым: «есть ли личный» читается по наличию ключа.
    """
    if limits is None or ЛИЧНЫЙ_ПОТОЛОК not in limits:
        return limits
    мешок = dict(limits)
    значение = мешок.get(ЛИЧНЫЙ_ПОТОЛОК)
    if значение is None or (isinstance(значение, str) and not значение.strip()):
        мешок.pop(ЛИЧНЫЙ_ПОТОЛОК)
        return мешок
    микродоллары = _разобрать_доллары(
        значение, where=f"body.limits.{ЛИЧНЫЙ_ПОТОЛОК}")
    # Храним числом долларов — так его видит и правит владелец; точность
    # до микродоллара `float` держит с запасом на этих величинах.
    мешок[ЛИЧНЫЙ_ПОТОЛОК] = float(Decimal(микродоллары) / МИЛЛИОН)
    return мешок


def личный_потолок(user) -> int | None:
    """Личный потолок общего ключа, микродолларами, или `None` — не поставлен."""
    from ..admin.service import лимит                       # noqa: PLC0415

    значение = лимит(user, ЛИЧНЫЙ_ПОТОЛОК, None)
    if значение is None:
        return None
    try:
        return max(0, микро(значение))
    except (InvalidOperation, ValueError):
        беды.warning("users.limits[%s] у %s не число: %r", ЛИЧНЫЙ_ПОТОЛОК,
                     getattr(user, "id", "?"), значение)
        return None


def потолок(s: Session, user) -> tuple[int, bool]:
    """Потолок общего ключа этого человека: `(микродоллары, личный ли)`."""
    личный = личный_потолок(user)
    if личный is not None:
        return личный, True
    return потолок_по_умолчанию(s), False


# ── расход ───────────────────────────────────────────────────────────────────

def начало_месяца(момент: datetime.datetime | None = None) -> datetime.datetime:
    """Граница месяца — та же, что у внутренних единиц (`jobs.service`)."""
    from ..jobs.service import начало_месяца as граница      # noqa: PLC0415

    return граница(момент)


def потрачено(s: Session, user_id: str, *, источник: str = ОБЩИЙ,
              начало: datetime.datetime | None = None) -> int:
    """Микродолларов потрачено человеком за месяц на ключе этого источника."""
    порог = начало or начало_месяца()
    return int(s.scalar(
        select(func.coalesce(func.sum(LlmUsage.cost_micros), 0))
        .where(LlmUsage.user_id == user_id, LlmUsage.key_source == источник,
               LlmUsage.period_at >= порог)) or 0)


_СУММЫ = (func.coalesce(func.sum(LlmUsage.cost_micros), 0),
          func.coalesce(func.sum(LlmUsage.input_tokens), 0),
          func.coalesce(func.sum(LlmUsage.cache_hit_tokens), 0),
          func.coalesce(func.sum(LlmUsage.output_tokens), 0),
          func.coalesce(func.sum(LlmUsage.calls), 0),
          func.count(LlmUsage.id),
          func.coalesce(func.sum(LlmUsage.unpriced_calls), 0))


def _сумма(строка) -> dict:
    """Строка сумм (`_СУММЫ`) → словарь наружу."""
    деньги, вход, кэш, выход, вызовы, заданий, без_цены = строка
    return {"cost_micros": int(деньги or 0), "cost_usd": доллары(деньги),
            "input_tokens": int(вход or 0), "cache_hit_tokens": int(кэш or 0),
            "output_tokens": int(выход or 0), "calls": int(вызовы or 0),
            "jobs": int(заданий or 0), "unpriced_calls": int(без_цены or 0)}


def _пусто() -> dict:
    return _сумма((0, 0, 0, 0, 0, 0, 0))


def по_людям(s: Session, *, начало: datetime.datetime | None = None,
             user_id: str | None = None) -> dict[str, dict]:
    """Расход за месяц по людям: `{user_id: {"own": {...}, "shared": {...}}}`.

    Одним запросом с группировкой — список людей в админке это сотни строк, и
    запрос на строку превратил бы страницу в сотни запросов (тот же довод, что
    у `jobs.service.расход_за_месяц`). Человека без расхода в ответе нет:
    читать с умолчанием (`пустой_расход()`).
    """
    порог = начало or начало_месяца()
    запрос = (select(LlmUsage.user_id, LlmUsage.key_source, *_СУММЫ)
              .where(LlmUsage.period_at >= порог)
              .group_by(LlmUsage.user_id, LlmUsage.key_source))
    if user_id is not None:
        запрос = запрос.where(LlmUsage.user_id == user_id)
    итог: dict[str, dict] = {}
    for uid, источник, *суммы in s.execute(запрос).all():
        if источник not in (СВОЙ, ОБЩИЙ):
            continue
        итог.setdefault(uid, пустой_расход())[источник] = _сумма(суммы)
    return итог


def пустой_расход() -> dict:
    return {СВОЙ: _пусто(), ОБЩИЙ: _пусто()}


def итог_месяца(s: Session, *, начало: datetime.datetime | None = None) -> dict:
    """Расход всей службы за месяц по источнику и сколько людей на общем."""
    порог = начало or начало_месяца()
    итог = пустой_расход()
    for источник, *суммы in s.execute(
            select(LlmUsage.key_source, *_СУММЫ)
            .where(LlmUsage.period_at >= порог)
            .group_by(LlmUsage.key_source)).all():
        if источник in итог:
            итог[источник] = _сумма(суммы)
    людей = int(s.scalar(
        select(func.count(func.distinct(LlmUsage.user_id)))
        .where(LlmUsage.period_at >= порог, LlmUsage.key_source == ОБЩИЙ)) or 0)
    return {**итог, "shared_people": людей, "period_start": порог.isoformat()}


def сводка(s: Session, user, *, расход: dict | None = None) -> dict:
    """Общий ключ этого человека: потолок, потрачено, осталось. Наружу.

    Одна форма на три места — `GET /api/usage`, карточку в админке и отказ, —
    чтобы «осталось» не считалось трижды по-разному. `расход` — уже
    посчитанный `по_людям(...)[user.id]`, чтобы список людей не спрашивал
    базу второй раз на строку.
    """
    начало = начало_месяца()
    if расход is None:
        расход = по_людям(s, начало=начало, user_id=user.id).get(
            user.id) or пустой_расход()
    предел, личный = потолок(s, user)
    общий = расход[ОБЩИЙ]["cost_micros"]
    return {
        "cap_micros": предел,
        "cap_usd": доллары(предел),
        "cap_personal": личный,
        "spent_micros": общий,
        "spent_usd": доллары(общий),
        "remaining_micros": max(0, предел - общий),
        "remaining_usd": доллары(max(0, предел - общий)),
        "exhausted": общий >= предел,
        "period_start": начало.isoformat(),
        "own": расход[СВОЙ],
        "shared": расход[ОБЩИЙ],
    }


def исчерпан(s: Session, user) -> tuple[bool, int, int]:
    """`(исчерпан ли, потрачено, потолок)` — микродолларами, по общему ключу."""
    предел, _ = потолок(s, user)
    уже = потрачено(s, user.id)
    return уже >= предел, уже, предел


def отказ(уже: int, предел: int, *, where: str) -> ApiError:
    """`402 shared_budget_exhausted` с цифрами. Одна форма на все рубежи."""
    if предел <= 0:
        текст = ("The shared provider key is not available to you: add your "
                 "own key in settings or ask the administrator")
    else:
        текст = (f"The monthly cap on the shared provider key is used up: "
                 f"{словами(уже)} spent of {словами(предел)}. Add your own "
                 f"key in settings or ask the administrator")
    return ApiError(SHARED_BUDGET_EXHAUSTED, текст, 402, where=where)


def проверить(s: Session, user, *, where: str = "body.payload.endpoint") -> None:
    """Пустить ли прогон на общем ключе. Исчерпан — `402`."""
    кончился, уже, предел = исчерпан(s, user)
    if кончился:
        raise отказ(уже, предел, where=where)


def проверить_перед_постановкой(s: Session, settings, user, payload: dict | None,
                                *, where: str = "body.payload.endpoint") -> None:
    """Рубеж постановки: задание пойдёт на общем ключе, а потолок исчерпан?

    Смотрит только задания, которые называют поставщика (`payload.endpoint`),
    — так их узнаёт и сам прогон (`handlers.common._пресет_из`). Незнакомое
    имя поставщика здесь не отказ: отказ `unknown_provider` скажет прогон, а
    постановка не должна придумывать второй текст для той же беды.
    """
    имя = str((payload or {}).get("endpoint") or "").strip().lower()
    if not имя:
        return
    from ..keys import service as ключи                     # noqa: PLC0415

    if имя not in ключи.model_providers():
        return
    if ключи.source_of(settings, s, user.id, имя) != ОБЩИЙ:
        return
    проверить(s, user, where=where)


# ── история человека ─────────────────────────────────────────────────────────

def по_месяцам(s: Session, user_id: str, *, months: int = 12) -> list[dict]:
    """Расход человека по месяцам, новые сверху: свой и общий ключ раздельно.

    Месяцы складываются здесь, а не в SQL: усечение даты до месяца у SQLite и
    PostgreSQL пишется по-разному, а строк у одного человека за год — сотни.
    """
    сейчас = начало_месяца()
    год, месяц = сейчас.year, сейчас.month - (max(1, months) - 1)
    while месяц <= 0:
        год, месяц = год - 1, месяц + 12
    порог = сейчас.replace(year=год, month=месяц)
    месяцы: dict[str, dict] = {}
    for строка in s.scalars(select(LlmUsage)
                            .where(LlmUsage.user_id == user_id,
                                   LlmUsage.period_at >= порог)):
        if строка.key_source not in (СВОЙ, ОБЩИЙ) or строка.period_at is None:
            continue
        имя = f"{строка.period_at.year:04d}-{строка.period_at.month:02d}"
        место = месяцы.setdefault(имя, пустой_расход())[строка.key_source]
        место["cost_micros"] += int(строка.cost_micros or 0)
        место["input_tokens"] += int(строка.input_tokens or 0)
        место["cache_hit_tokens"] += int(строка.cache_hit_tokens or 0)
        место["output_tokens"] += int(строка.output_tokens or 0)
        место["calls"] += int(строка.calls or 0)
        место["jobs"] += 1
        место["unpriced_calls"] += int(строка.unpriced_calls or 0)
    итог = []
    for имя in sorted(месяцы, reverse=True):
        for часть in месяцы[имя].values():
            часть["cost_usd"] = доллары(часть["cost_micros"])
        итог.append({"month": имя, **месяцы[имя]})
    return итог


def последние(s: Session, user_id: str, *, limit: int = 50) -> list[dict]:
    """Последние задания человека с их расходом, новые сверху."""
    return [строка.to_dict() for строка in s.scalars(
        select(LlmUsage).where(LlmUsage.user_id == user_id)
        .order_by(LlmUsage.period_at.desc(), LlmUsage.created_at.desc())
        .limit(max(1, min(int(limit), 500))))]


# ── запись ───────────────────────────────────────────────────────────────────

def завести(s: Session, job, *, provider: str, model: str, source: str) -> None:
    """Строка расхода задания. Уже есть (повторный захват) — обновить слова.

    `period_at` — `jobs.created_at`: месяц задания, а не месяц вызова.
    """
    строка = s.scalar(select(LlmUsage).where(LlmUsage.job_id == job.id))
    if строка is None:
        s.add(LlmUsage(user_id=job.user_id, job_id=job.id,
                       project_id=job.project_id, job_kind=job.kind or "",
                       period_at=job.created_at or now(), provider=provider,
                       model=model or "", key_source=source))
    else:
        строка.provider = provider
        строка.model = model or строка.model
        строка.key_source = source
    s.flush()


def прибавить(s: Session, job_id: str, *, input_tokens: int,
              cache_hit_tokens: int, cache_write_tokens: int,
              output_tokens: int, cost_micros: int | None,
              measured: bool, unpriced: bool = False) -> None:
    """Один вызов модели — к строке задания. Приращением в самой базе.

    `UPDATE … SET x = x + :n`, а не «прочитал, сложил, записал»: вызовы одного
    задания бывают и параллельными, и тогда второе теряет чужую прибавку.
    """
    s.execute(update(LlmUsage).where(LlmUsage.job_id == job_id).values(
        calls=LlmUsage.calls + 1,
        estimated_calls=LlmUsage.estimated_calls + (0 if measured else 1),
        input_tokens=LlmUsage.input_tokens + int(input_tokens),
        cache_hit_tokens=LlmUsage.cache_hit_tokens + int(cache_hit_tokens),
        cache_write_tokens=LlmUsage.cache_write_tokens + int(cache_write_tokens),
        output_tokens=LlmUsage.output_tokens + int(output_tokens),
        cost_micros=LlmUsage.cost_micros + int(cost_micros or 0),
        unpriced_calls=LlmUsage.unpriced_calls + (1 if unpriced else 0),
        updated_at=now()))


def запасная_цена(provider: str):
    """Самая дорогая известная цена поставщика: по каждому полю — максимум.

    Нужна одному случаю — вызову на **общем** ключе моделью, цены которой
    ни пресет, ни `KORITSU_LLM_PRICE_<ПРЕСЕТ>` не знают. Ноль там означал бы,
    что потолок общего ключа на этой модели не срабатывает вовсе; максимум по
    известным моделям поставщика даёт переплату в учёте, а не дыру в потолке.
    Вызов при этом помечается `unpriced_calls`, и админка просит завести цену.
    Ничего не известно — `None`: тогда честно ноль и та же пометка.
    """
    import llm                                              # noqa: PLC0415

    имя = str(provider or "").strip().lower()
    кандидаты = []
    if имя == "deepseek":
        кандидаты = [llm.presets.deepseek_prices(м) for м in llm.presets.DEEPSEEK_ЦЕНЫ]
    elif имя == "openrouter":
        кандидаты = [описание.get("prices") for описание
                     in getattr(llm.presets, "OPENROUTER_МОДЕЛИ", {}).values()]
    try:
        кандидаты.append(llm.presets.make(имя).prices)
    except KeyError:
        pass
    годные = [ц for ц in кандидаты if ц is not None and ц.filled()]
    if not годные:
        return None

    def наибольшая(поле: str):
        значения = [getattr(ц, поле) for ц in годные if getattr(ц, поле) is not None]
        return max(значения) if значения else None

    return llm.Prices(input_per_mtok=наибольшая("input_per_mtok"),
                      output_per_mtok=наибольшая("output_per_mtok"),
                      cache_read_per_mtok=наибольшая("cache_read_per_mtok"),
                      cache_write_per_mtok=наибольшая("cache_write_per_mtok"))


class Счётчик:
    """Наблюдатель расхода на endpoint'е задания (`llm.observe`).

    `before` — рубеж «каждый вызов» (см. докстроку модуля): только на общем
    ключе. `after` — учёт: на любом ключе. Обе стороны открывают свою короткую
    сессию: держать транзакцию весь прогон нельзя (`jobs/context.py`).
    """

    def __init__(self, ctx, *, source: str, provider: str = ""):
        self.ctx = ctx
        self.source = source
        self.provider = provider

    def before(self, spec, request) -> None:
        if self.source != ОБЩИЙ:
            return
        from llm import ErrorKind, LlmError                 # noqa: PLC0415

        from ..accounts.models import User                  # noqa: PLC0415

        with self.ctx.session_scope() as s:
            человек = s.get(User, self.ctx.job.user_id)
            if человек is None:
                return
            кончился, уже, предел = исчерпан(s, человек)
            if кончился:
                s.execute(update(LlmUsage)
                          .where(LlmUsage.job_id == self.ctx.job_id)
                          .values(budget_stopped=True))
        if кончился:
            # Флаг на контексте: наружу задание уйдёт кодом
            # `shared_budget_exhausted`, чем бы ни кончил его обработчик
            # (`jobs/child.позвать`).
            self.ctx.shared_budget_hit = True
            raise LlmError(ErrorKind.LIMIT_EXCEEDED,
                           f"потолок общего ключа исчерпан: потрачено "
                           f"{словами(уже)} из {словами(предел)}")

    def after(self, spec, usage) -> None:
        from llm import usage as расчёт                     # noqa: PLC0415

        try:
            цена = расчёт.cost(usage, spec.prices, at=now())
            без_цены = цена is None
            if без_цены and self.source == ОБЩИЙ:
                # Цены модели нет, а платит владелец: считаем по самой дорогой
                # известной цене поставщика, а не нулём — иначе потолок общего
                # ключа на такой модели не сработал бы никогда.
                запасная = запасная_цена(self.provider)
                if запасная is not None:
                    цена = расчёт.cost(usage, запасная)
            микродоллары = None if цена is None else микро(цена)
            with self.ctx.session_scope() as s:
                прибавить(s, self.ctx.job_id,
                          input_tokens=usage.input + usage.cache_read
                          + usage.cache_write,
                          cache_hit_tokens=usage.cache_read,
                          cache_write_tokens=usage.cache_write,
                          output_tokens=usage.output,
                          cost_micros=микродоллары,
                          measured=bool(usage.measured), unpriced=без_цены)
        except Exception:                                   # noqa: BLE001
            # Учёт не роняет прогон (см. `llm.backends.base._отчитаться`), но и
            # не молчит: потерянная строка расхода — это деньги мимо потолка.
            беды.exception("расход вызова модели не записан (задание %s)",
                           self.ctx.job_id)


__all__ = ["SHARED_BUDGET_EXHAUSTED", "ЛИЧНЫЙ_ПОТОЛОК", "ПОТОЛОК_ПО_УМОЛЧАНИЮ",
           "ОБЩИЙ", "СВОЙ", "микро", "доллары", "словами", "потолок_по_умолчанию",
           "поставить_потолок_по_умолчанию", "проверить_личные",
           "личный_потолок", "потолок", "потрачено", "по_людям",
           "пустой_расход", "итог_месяца", "сводка", "исчерпан", "отказ",
           "проверить", "проверить_перед_постановкой", "по_месяцам",
           "последние", "завести", "прибавить", "запасная_цена", "Счётчик"]
