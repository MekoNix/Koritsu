"""
routes — админка службы: `/api/admin`.

    GET   /api/admin/users            200  люди: план, квота, расход за месяц
    POST  /api/admin/users            201  завести человека + ссылка сброса
    PATCH /api/admin/users/{user_id}  200  план, лимиты, права, блокировка
    GET   /api/admin/plans            200  справочник планов: потолок и квота
    GET   /api/admin/queue            200  очередь: сколько ждёт, слоты, воркеры
    GET   /api/admin/jobs             200  задания всех людей: фильтры, расход, студия
    GET   /api/admin/jobs/{job_id}    200  одно задание с событиями
    POST  /api/admin/jobs/{job_id}/cancel 200  остановить задание (журнал безопасности)
    GET   /api/admin/security         200  события безопасности, новые сверху
    GET   /api/admin/stats            200  расход, задания и регистрации по дням
    GET    /api/admin/shared-keys                     200  общие ключи служб
    PUT    /api/admin/shared-keys/{provider}          200  завести, сменить ключ или модель
    DELETE /api/admin/shared-keys/{provider}          204  отозвать
    GET    /api/admin/shared-keys/{provider}/models   200  модели по общему ключу
    GET    /api/admin/shared-models                   200  модели общего ключа и известные модели
    POST   /api/admin/shared-models                   201  разрешить модель (409 model_exists)
    PATCH  /api/admin/shared-models/{model_id}        200  подпись, цены, включена, умолчание
    DELETE /api/admin/shared-models/{model_id}        204  убрать модель из списка
    GET    /api/admin/shared-budget                   200  потолок по умолчанию и расход за месяц
    PUT    /api/admin/shared-budget                   200  поставить потолок по умолчанию
    GET    /api/admin/users/{user_id}/llm-usage       200  расход человека по месяцам и заданиям
    GET    /api/admin/users/{user_id}                 200  карточка: сессии, ключи, работы
    DELETE /api/admin/users/{user_id}                 200  стереть человека (почта — подтверждение)
    POST   /api/admin/users/{user_id}/sessions/revoke 200  выйти со всех устройств
    GET    /api/admin/users/{user_id}/files           200  файлы человека на томе
    GET    /api/admin/users/{user_id}/files/download  200  один файл
    DELETE /api/admin/users/{user_id}/files           204  удалить один файл
    GET    /api/admin/users/{user_id}/files/archive   200  все файлы одним zip

**Потолок общего ключа — тоже здесь** (`runs/spend.py` объясняет, где он
стоит). Личный — ключ `shared_usd_monthly` в `limits` карточки человека,
доллары в месяц; не поставлен — потолок по умолчанию, который владелец правит
`PUT /api/admin/shared-budget`. Ноль — общего ключа у человека нет.

**Общий ключ службы — тоже здесь** (`keys/service.py` объясняет правило «свой,
иначе общий»). Владелец заводит ключ поставщика, на котором работают все, у
кого своего ключа этого поставщика нет, и выбирает ему модель. Сам ключ наружу
не уходит и отсюда: ответ несёт поставщика, модель, четыре последних знака,
когда и кем заведён. Заведение и отзыв пишутся событием безопасности
(`shared_key_set`, `shared_key_revoked`) — с поставщиком и без единого знака
ключа.

**Ссылка сброса показывается один раз и только здесь** (писем служба не шлёт).
Она уезжает в ответ `POST /api/admin/users` и больше
нигде не хранится открытой — в базе от неё лежит sha256, как от всякого токена
почты. Владелец передаёт её человеку сам; человек ставит пароль обычным
`/auth/reset`, тем же маршрутом, что и забывший пароль.

**Не-админ получает `403 forbidden`, а не `404`.** Это исключение из правила
«чужого не существует», и оно осознанное: `/api/admin` — не чужая строка, а
известный всем адрес, и прятать его бессмысленно, зато `403` честно говорит
вошедшему человеку, что он вошёл правильно, но не туда.

**Ключом сюда нельзя** (аккаунты и админка — только сессией сайта). Ключ
живёт в конфиге скрипта, а админка меняет планы и права.

**Белый список IP — на прокси, а не здесь.** У админки отдельный origin и
доступ по адресу на уровне Caddy. В коде остаётся только
флаг `users.is_admin`, и это не половина работы, а разделение: адрес проверяет
тот, кто видит настоящий адрес соединения, а служба за прокси видит заголовок,
который пишет кто угодно (`accounts.service.client_ip` объясняет, почему).
Ставится флаг руками в базе — маршрута «сделай меня админом» нет и не будет:
его пришлось бы защищать тем самым флагом, которого ещё нет.

**Домен админки — второй рубеж, и он здесь.** Админка живёт на домене третьего
уровня; заданный `KORITSU_ADMIN_DOMAIN` означает, что на всяком другом имени
этих маршрутов **не существует** — `404`, до всякого разбора сессии
(`только_на_своём_домене`). Не задан (dev, стенд, машина без домена) — всё как
раньше, по флагу. Прятать за этим саму защиту нельзя и не нужно: и без домена,
и с ним внутрь пускает `require_admin`.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field

from ..db import SessionDep, now
from ..errors import NOT_FOUND, ApiError
from ..settings import имя_хоста
from ..workspaces.deps import CurrentUser
from . import service
from .models import SHARED_KEY_REVOKED, SHARED_KEY_SET

FORBIDDEN = service.FORBIDDEN


def только_на_своём_домене(request: Request) -> None:
    """Зависимость: этот запрос пришёл на домен админки, иначе `404 not_found`.

    Молчит, пока `KORITSU_ADMIN_DOMAIN` не задан: на машине разработчика и на
    стенде имени у сайта нет вовсе, и делить там нечего.

    `404`, а не `403`, и это не противоречит соседнему правилу («не-админ
    получает `403`, потому что `/api/admin` — известный всем адрес»). Правила
    отвечают на разные вопросы: `403` говорит вошедшему человеку, что он вошёл
    правильно, но не туда, а `404` говорит **чужому имени**, что здесь такого
    маршрута нет. Разное сообщение по одному адресу на разных доменах — это и
    есть разделение входов: с домена сайта админка не видна вовсе.

    `X-Forwarded-Host` читается **только** при `trust_proxy` — по той же
    причине, по какой так же читается `X-Forwarded-For`
    (`accounts.service.client_ip`): на открытом порту заголовок пишет кто
    угодно, и поверив ему, служба отдала бы админку одной строкой в curl. За
    своим прокси, наоборот, без него не обойтись: `Host` там — имя, с которым
    Caddy пошёл в службу, а не то, что набрал человек.
    """
    settings = request.app.state.settings
    свой = settings.admin_domain
    if not свой:
        return
    пришло = ""
    if settings.trust_proxy:
        # Первый в списке: прокси дописывают свои справа, слева — тот, к кому
        # пришёл человек.
        пришло = request.headers.get("x-forwarded-host", "").split(",")[0]
    if not пришло:
        пришло = request.headers.get("host", "")
    # Порт сравнивается, только если он записан в самой настройке. Записан —
    # значит админка живёт на своём порту того же адреса, что и сайт
    # (`http://IP:8443` на машине без домена), и тот же `IP` без порта — это
    # основной вход, то есть чужое имя. Не записан — порт ничего не решает:
    # имя у админки своё, а смотрят её хоть по `127.0.0.1:<порт>` стенда.
    с_портом = свой != имя_хоста(свой, с_портом=False)
    if имя_хоста(пришло, с_портом=с_портом) != свой:
        raise ApiError(NOT_FOUND, "Not found", 404)


def require_admin(user: CurrentUser) -> object:
    """Зависимость: этот человек — владелец службы, иначе `403 forbidden`.

    Вешается на весь роутер разом (`dependencies=` ниже), а не на маршруты:
    админка, где защищён каждый маршрут, кроме забытого, — это незащищённая
    админка, и забыть тут легче всего при добавлении четвёртой страницы.
    """
    if not getattr(user, "is_admin", False):
        raise ApiError(FORBIDDEN, "Administrator access required", 403)
    return user


# Домен — первой зависимостью, права — второй: FastAPI разбирает их по порядку,
# и на чужом имени маршрут обязан не существовать раньше, чем служба заглянет в
# сессию. Иначе ответ отличал бы «нет такого адреса» от «есть, но не вам» по
# коду `401` у не вошедшего.
router = APIRouter(prefix="/admin", tags=["admin"],
                   dependencies=[Depends(только_на_своём_домене),
                                 Depends(require_admin)])


class UserPatchIn(BaseModel):
    """Тело `PATCH /api/admin/users/{id}`: только то, что владелец и правит.

    Все поля необязательны, и не заданное не трогается: правка «сменить план»
    не должна молча обнулять лимиты, поставленные в прошлый раз.
    """

    plan: str | None = Field(default=None, max_length=32,
                             description="Subscription plan, e.g. free or pro")
    is_admin: bool | None = Field(
        default=None, description="Grant or revoke administrator access")
    limits: dict | None = Field(
        default=None,
        description=("Per-user limit overrides, replaced as a whole; known "
                     "keys: monthly_units, quota_bytes, shared_usd_monthly "
                     "(monthly cap in US dollars on the shared provider key; "
                     "0 means no shared key). Empty means defaults."))
    blocked: bool | None = Field(
        default=None,
        description=("Block or unblock the account. Blocking revokes every "
                     "session; the person is refused with account_blocked at "
                     "sign-in, on the site and with an API token alike."))


class UserCreateIn(BaseModel):
    """Тело `POST /api/admin/users`: кого заводит владелец.

    Пароля здесь нет и быть не может: владелец не придумывает человеку пароль
    и не пересылает его — он передаёт ссылку сброса, а пароль человек ставит
    сам. Ник необязателен: не названный берётся из почты (`ник_из_почты`).
    """

    email: str = Field(max_length=320,
                       description="Email of the person to create")
    plan: str | None = Field(default=None, max_length=32,
                             description="Plan from GET /api/admin/plans")
    nickname: str | None = Field(
        default=None, max_length=128,
        description="Nickname; derived from the email when left out")


@router.get("/users", operation_id="admin_list_users",
            summary="List people with plan, quota and spending",
            description=(
                "Everyone registered, newest first: plan, storage quota and "
                "bytes used, spending in internal units this calendar month. "
                "403 forbidden."))
def люди(request: Request, s: SessionDep,
         limit: int = Query(200, ge=1, le=1000),
         q: str | None = Query(None, max_length=320,
                               description="Substring of email or nickname, or an exact id"),
         blocked: bool | None = Query(None, description="Only blocked / not blocked"),
         admin: bool | None = Query(None, description="Only administrators / others"),
         deleted: bool | None = Query(None, description="Only deleted / live accounts"),
         shared_spend: bool | None = Query(
             None, description="Only people who used the shared key this month / did not")
         ) -> dict:
    """Список людей. Расход и занятое место считаются, а не хранятся."""
    return {"users": service.люди(s, request.app.state.settings, limit=limit,
                                  q=q, blocked=blocked, admin=admin,
                                  deleted=deleted, shared_spend=shared_spend)}


def _карточка(s, settings, user) -> dict:
    """Карточка одного человека с посчитанными расходом и местом.

    Одной функцией на все три маршрута, которые её отдают: список, создание и
    правка обязаны показывать одно и то же число, а три выкладки по месту
    разошлись бы на первой же новой колонке.
    """
    from ..jobs.service import расход_за_месяц
    from ..projects import bytes_used
    from ..runs import spend

    s.flush()
    # Сумма — из общего места (`jobs.service`), и по одному человеку: карточка
    # после правки показывает то же число, что покажут список и `GET /api/usage`.
    расход = расход_за_месяц(s, user_id=user.id).get(user.id, 0)
    return service.карточка_человека(user, settings,
                                     bytes_used=bytes_used(s, settings, user.id),
                                     spent_units=расход,
                                     llm_spend=spend.сводка(s, user))


@router.post("/users", status_code=201, operation_id="admin_create_user",
             summary="Create a person and issue a password reset link",
             description=(
                 "Creates a confirmed account with no password and returns a "
                 "one-time password reset link (reset_url) next to the usual "
                 "person card. The service sends no mail: the administrator "
                 "passes the link on, and the person sets a password through "
                 "the ordinary reset page. The link is shown once and is not "
                 "stored in the clear. 409 email_taken, 409 nickname_taken, "
                 "400 unknown_plan, 422 validation_failed, 403 forbidden."))
def завести(тело: UserCreateIn, request: Request, s: SessionDep) -> dict:
    """Завести человека руками владельца и выдать ему ссылку сброса."""
    settings = request.app.state.settings
    user, ссылка = service.завести_человека(
        s, settings, email=тело.email, plan=тело.plan,
        nickname=тело.nickname, request=request)
    return {"user": _карточка(s, settings, user), "reset_url": ссылка}


@router.patch("/users/{user_id}", operation_id="admin_patch_user",
              summary="Change plan, limits, administrator access or blocking",
              description=(
                  "Changes a person's plan, per-user limit overrides, "
                  "administrator flag and blocking. Fields left out are left "
                  "alone; limits are replaced as a whole. Blocking revokes "
                  "every session of that person. 404 not_found, "
                  "400 unknown_plan, 403 forbidden."))
def поправить(user_id: str, тело: UserPatchIn, request: Request,
              s: SessionDep) -> dict:
    """Сменить план, лимиты, флаг владельца и блокировку."""
    settings = request.app.state.settings
    user = service.поправить(s, user_id, plan=тело.plan,
                             is_admin=тело.is_admin, limits=тело.limits,
                             blocked=тело.blocked, request=request)
    return _карточка(s, settings, user)


@router.get("/plans", operation_id="admin_plans",
            summary="Plans with their monthly ceiling and storage quota",
            description=(
                "The plans this service knows, in order: name, monthly "
                "ceiling in internal units and storage quota in bytes. The "
                "only values PATCH /api/admin/users accepts as a plan. "
                "403 forbidden."))
def планы(request: Request) -> dict:
    """Справочник планов. Числа — из настроек, список — из кода.

    Сколько людей на каком плане, здесь нет намеренно: это вопрос к списку
    людей, и складывать два ответа в один маршрут значило бы пересчитывать всю
    таблицу `users` каждый раз, когда сайту нужны три строки справочника.
    """
    from ..runs.limits import справочник

    return {"plans": справочник(request.app.state.settings)}


@router.get("/queue", operation_id="admin_queue",
            summary="Queue state, slots and workers",
            description=(
                "How many jobs wait and run, broken down by kind; the slot "
                "limits this machine runs with; and the workers currently "
                "holding a job, with the age of their last heartbeat. "
                "403 forbidden."))
def очередь(request: Request, s: SessionDep) -> dict:
    """Состояние очереди целиком: это страница «жива ли машина»."""
    return service.очередь(s, request.app.state.settings)


@router.get("/security", operation_id="admin_security_events",
            summary="Security events, newest first",
            description=(
                "Failed logins, account locks, rate limits, refused CSRF and "
                "revoked tokens: when, from which address, about whom. Never "
                "carries passwords, token strings or email addresses. "
                "403 forbidden."))
def события(s: SessionDep,
            kind: str | None = Query(None, max_length=32,
                                     description="Only events of this kind"),
            limit: int = Query(service.СОБЫТИЙ_ПО_УМОЛЧАНИЮ, ge=1,
                               le=service.СОБЫТИЙ_МАКСИМУМ)) -> dict:
    """События безопасности из таблицы — тот же поток, что уходит в stderr."""
    строки = service.события(s, kind=kind, limit=limit)
    return {"events": [service.карточка_события(e) for e in строки]}


@router.get("/stats", operation_id="admin_stats",
            summary="Spending, jobs and registrations over the last days",
            description=(
                "Spending in internal units per day, jobs of the period "
                "broken down by kind with the failed ones counted, "
                "registrations per day and how many people ran anything. "
                "Days are consecutive UTC days, empty ones included. "
                "403 forbidden."))
def сводка(s: SessionDep,
           days: int = Query(service.СВОДКА_ДНЕЙ_ПО_УМОЛЧАНИЮ, ge=1,
                             le=service.СВОДКА_ДНЕЙ_МАКСИМУМ,
                             description="How many days back to count")) -> dict:
    """Ряды для графиков админки. Почему отдельным маршрутом — см. `service.сводка`."""
    return service.сводка(s, days=days)


@router.get("/jobs", operation_id="admin_jobs",
            summary="Jobs of everyone, newest first",
            description=(
                "Jobs in any state with who ran them, the work and report "
                "they belong to, duration, provider spend and whether they "
                "came from the report studio; counts per status under the "
                "same filters; the job kinds seen. `q` matches email, "
                "nickname, user id or job id. 400 unknown_job_status, "
                "403 forbidden."))
def задания(s: SessionDep,
            status: list[str] | None = Query(None, description="Only these states"),
            kind: str | None = Query(None, max_length=32),
            user_id: str | None = Query(None, max_length=64),
            project_id: str | None = Query(None, max_length=64),
            q: str | None = Query(None, max_length=320),
            since_hours: int | None = Query(None, ge=1, le=24 * 365),
            limit: int = Query(100, ge=1, le=500)) -> dict:
    """Строки очереди целиком — не только ждущие. См. `admin/jobs.py`."""
    from ..jobs.service import check_status
    from . import jobs as админ_задания

    состояния = [check_status(x) for x in status or [] if x]
    return админ_задания.список(s, status=состояния or None, kind=kind,
                                 user_id=user_id, q=q, project_id=project_id,
                                 since_hours=since_hours, limit=limit)


@router.get("/jobs/{job_id}", operation_id="admin_job",
            summary="One job with its events",
            description=("The job card as in the list, its payload with long "
                         "strings shortened, and its events in order. "
                         "404 not_found, 403 forbidden."))
def задание(job_id: str, s: SessionDep) -> dict:
    from . import jobs as админ_задания

    return админ_задания.одно(s, job_id)


@router.post("/jobs/{job_id}/cancel", operation_id="admin_cancel_job",
             summary="Stop someone's job",
             description=("A waiting job is cancelled at once, a running one "
                          "is asked to stop between steps. Written to the "
                          "security log. 409 already_finished, 404 not_found, "
                          "403 forbidden."))
def отменить_задание(job_id: str, request: Request, s: SessionDep,
                     admin_user: CurrentUser) -> dict:
    from ..jobs.service import отменить
    from . import jobs as админ_задания
    from .models import ADMIN_JOB_CANCELLED

    з = админ_задания.найти(s, job_id)
    отменить(s, з)
    _в_оба(request, ADMIN_JOB_CANCELLED, user=з.user_id, by=admin_user.id,
           job=з.id, job_kind=з.kind)
    s.commit()
    return админ_задания.одно(s, з.id)


# ── общие ключи службы ───────────────────────────────────────────────────────



class SharedKeyIn(BaseModel):
    """Тело `PUT /api/admin/shared-keys/{provider}`.

    Оба поля необязательны, и это не небрежность: одна дверь делает три дела.
    `key` задан — новый ключ (прежний отзывается); не задан — правится только
    модель живого ключа. `model` не задан — при смене ключа модель переезжает
    с прежнего, пустая строка — умолчание пресета.
    """

    key: str | None = Field(default=None, max_length=512,
                            description="Provider API key; omit to keep the key")
    model: str | None = Field(
        default=None, max_length=128,
        description="Model at the provider; empty is the preset default, "
                    "omitted keeps the current one")


def _карточки_общих(s, строки) -> list[dict]:
    """Строки общих ключей с почтой того, кто завёл. Один запрос на всех."""
    from ..accounts.models import User

    кто = {строка.created_by for строка in строки if строка.created_by}
    почты = ({u.id: u.email for u in s.query(User).filter(User.id.in_(кто))}
             if кто else {})
    return [строка.to_dict(почты.get(строка.created_by)) for строка in строки]


@router.get("/shared-keys", operation_id="admin_list_shared_keys",
            summary="Shared provider keys of the service",
            description=(
                "Lists the live shared keys: provider, chosen model, last four "
                "characters, when and by whom it was set. People without a "
                "key of their own for that provider run on it. The key itself "
                "is never returned. `providers` names those a shared key can "
                "be set for. 403 forbidden."))
def общие_ключи(s: SessionDep) -> dict:
    """Живые общие ключи и список поставщиков, для которых их можно завести."""
    from ..keys import service as ключи

    return {"providers": list(ключи.model_providers()),
            "keys": _карточки_общих(s, ключи.list_shared_keys(s))}


@router.put("/shared-keys/{provider}", operation_id="admin_set_shared_key",
            summary="Set or replace a shared provider key, or its model",
            description=(
                "With `key`: stores it encrypted as the provider's shared key; "
                "the previous one is revoked. Without `key`: changes the model "
                "of the live shared key. `model` empty means the preset "
                "default; omitted, it is kept. The response carries the last "
                "four characters only. 400 unknown_provider, 400 invalid_key, "
                "403 forbidden."))
def завести_общий(provider: str, тело: SharedKeyIn, request: Request,
                  s: SessionDep, user: CurrentUser) -> dict:
    """Завести или сменить общий ключ. Кэш списков моделей — забыть целиком."""
    from ..accounts.service import событие as в_оба_журнала
    from ..keys import catalog
    from ..keys import service as ключи

    строка = ключи.set_shared_key(s, request.app.state.settings, provider,
                                  ключ=тело.key, model=тело.model,
                                  created_by=user.id)
    catalog.сбросить_кэш()
    if тело.key is not None:
        # Поставщик и модель — да, ни одного знака ключа — нет: журнал
        # безопасности читают глазами и выгружают.
        в_оба_журнала(request, SHARED_KEY_SET, user=user.id,
                      provider=строка.provider)
    return _карточки_общих(s, [строка])[0]


@router.delete("/shared-keys/{provider}", status_code=204,
               operation_id="admin_revoke_shared_key",
               summary="Revoke a shared provider key",
               description=(
                   "Revokes the provider's shared key. People without a key "
                   "of their own are refused with no_key from then on. No "
                   "shared key answers alike. 400 unknown_provider, "
                   "403 forbidden."))
def отозвать_общий(provider: str, request: Request, s: SessionDep,
                   user: CurrentUser) -> Response:
    """Отозвать. Не было ключа — тот же `204`: состояние то же."""
    from ..accounts.service import событие as в_оба_журнала
    from ..keys import catalog
    from ..keys import service as ключи

    строка = ключи.revoke_shared_key(s, provider)
    if строка is not None:
        catalog.сбросить_кэш()
        в_оба_журнала(request, SHARED_KEY_REVOKED, user=user.id,
                      provider=строка.provider)
    return Response(status_code=204)


@router.get("/shared-keys/{provider}/models",
            operation_id="admin_shared_key_models",
            summary="Models the provider offers on the shared key",
            description=(
                "Asks the provider, with the shared key, which models it has; "
                "same shape and cache as GET /api/keys/{provider}/models. "
                "Without a shared key the list is the preset model with "
                "`note: no_key`. 400 unknown_provider, 403 forbidden."))
def модели_общего(provider: str, request: Request, s: SessionDep,
                  refresh: bool = False) -> dict:
    """Список моделей по общему ключу — тем же разбором, что у человека."""
    from ..keys import catalog

    return catalog.shared_models(request.app.state.settings, s, provider,
                                 refresh=refresh)


# ── модели общего ключа ──────────────────────────────────────────────────────
#
# Какие модели общего ключа можно выбрать в чате студии, какая по умолчанию и
# почём (`keys/shared_models.py`). Пустой список — всё как раньше: модель
# самого общего ключа. Каждая правка — событие безопасности
# `admin_shared_model_changed`: список решает, за что служба платит.

class SharedModelIn(BaseModel):
    """Тело `POST /api/admin/shared-models`; у `PATCH` — любое подмножество."""

    provider: str = Field(max_length=64, description="Provider preset name")
    model: str = Field(min_length=1, max_length=128,
                       description="Model name at the provider")
    label: str | None = Field(default=None, max_length=128,
                              description="Name people see; empty is the model name")
    input_per_mtok: float | None = Field(
        default=None, ge=0, description="USD per million input tokens; null is the preset price")
    cache_read_per_mtok: float | None = Field(
        default=None, ge=0, description="USD per million cached input tokens; null is the preset price")
    output_per_mtok: float | None = Field(
        default=None, ge=0, description="USD per million output tokens; null is the preset price")
    enabled: bool | None = Field(default=None, description="Offered to people; default true")
    is_default: bool | None = Field(
        default=None, description="Used when nothing is picked; clears the others of the provider")


class SharedModelPatchIn(BaseModel):
    """Тело `PATCH /api/admin/shared-models/{model_id}`: только присланное."""

    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, min_length=1, max_length=128)
    label: str | None = Field(default=None, max_length=128)
    input_per_mtok: float | None = Field(default=None, ge=0)
    cache_read_per_mtok: float | None = Field(default=None, ge=0)
    output_per_mtok: float | None = Field(default=None, ge=0)
    enabled: bool | None = None
    is_default: bool | None = None
    position: int | None = Field(default=None, ge=0, le=10_000)


def _событие_модели(request, user, действие: str, строка) -> None:
    """Событие безопасности про список моделей: что сделали и с какой."""
    from .models import ADMIN_SHARED_MODEL_CHANGED

    _в_оба(request, ADMIN_SHARED_MODEL_CHANGED, user=user.id, action=действие,
           provider=строка.provider, model=строка.model,
           enabled=bool(строка.enabled), is_default=bool(строка.is_default))


@router.get("/shared-models", operation_id="admin_list_shared_models",
            summary="Models allowed on the shared keys",
            description=(
                "The models people may pick in the report studio chat on "
                "the service's shared key, with label, prices (null means "
                "the preset price; `effective_prices` is what a run is "
                "charged), enabled flag and default. `known` lists the "
                "models the presets know, with their prices, as "
                "suggestions. No rows for a provider means the shared "
                "key's own model only. 403 forbidden."))
def модели_общих(request: Request, s: SessionDep) -> dict:
    from ..keys import shared_models as выбор

    settings = request.app.state.settings
    return {"items": [выбор.карточка(settings, r) for r in выбор.строки(s)],
            "known": выбор.известные()}


@router.post("/shared-models", status_code=201,
             operation_id="admin_add_shared_model",
             summary="Allow a model on the shared key",
             description=(
                 "Adds a model to the list people pick from. `is_default` "
                 "true clears the default of the other models of that "
                 "provider. Written to the security log. "
                 "400 unknown_provider, 409 model_exists, 403 forbidden."))
def завести_модель(тело: SharedModelIn, request: Request, s: SessionDep,
                   user: CurrentUser) -> dict:
    from ..keys import shared_models as выбор

    строка = выбор.завести(s, тело.model_dump())
    _событие_модели(request, user, "added", строка)
    return выбор.карточка(request.app.state.settings, строка)


@router.patch("/shared-models/{model_id}",
              operation_id="admin_patch_shared_model",
              summary="Change a model on the shared key",
              description=(
                  "Changes only the fields sent. A price sent as null goes "
                  "back to the preset price. `is_default` true clears the "
                  "default of the other models of that provider. Written to "
                  "the security log. 400 unknown_provider, "
                  "409 model_exists, 404 not_found, 403 forbidden."))
def поправить_модель(model_id: str, тело: SharedModelPatchIn,
                     request: Request, s: SessionDep,
                     user: CurrentUser) -> dict:
    from ..keys import shared_models as выбор

    строка = выбор.найти(s, model_id)
    выбор.поправить(s, строка, тело.model_dump(exclude_unset=True))
    _событие_модели(request, user, "changed", строка)
    return выбор.карточка(request.app.state.settings, строка)


@router.delete("/shared-models/{model_id}", status_code=204,
               operation_id="admin_delete_shared_model",
               summary="Remove a model from the shared key list",
               description=(
                   "Removes the model from the list. Jobs already queued "
                   "with it are refused at start with model_not_allowed. "
                   "Written to the security log. 404 not_found, "
                   "403 forbidden."))
def убрать_модель(model_id: str, request: Request, s: SessionDep,
                  user: CurrentUser) -> Response:
    from ..keys import shared_models as выбор

    строка = выбор.найти(s, model_id)
    _событие_модели(request, user, "deleted", строка)
    выбор.удалить(s, строка)
    return Response(status_code=204)


# ── потолок общего ключа и расход поставщика ─────────────────────────────────

class SharedBudgetIn(BaseModel):
    """Тело `PUT /api/admin/shared-budget`: потолок по умолчанию в долларах."""

    default_cap_usd: float = Field(
        ge=0, description=("Monthly cap in US dollars on the shared provider "
                           "key for people without a cap of their own; 0 "
                           "means the shared key is not available to them"))


def _бюджет(s) -> dict:
    """Потолок по умолчанию и расход всей службы за месяц — одним ответом."""
    from ..runs import spend

    по_умолчанию = spend.потолок_по_умолчанию(s)
    return {"default_cap_micros": по_умолчанию,
            "default_cap_usd": spend.доллары(по_умолчанию),
            "month": spend.итог_месяца(s)}


@router.get("/shared-budget", operation_id="admin_shared_budget",
            summary="Default cap on the shared key and this month's spend",
            description=(
                "The default monthly cap in US dollars on the shared provider "
                "key (used for people without a cap of their own; 0 means the "
                "shared key is not available), and what the service spent at "
                "the provider since the first of the month: tokens and "
                "dollars on the shared key and on people's own keys, and how "
                "many people ran on the shared key. 403 forbidden."))
def бюджет(s: SessionDep) -> dict:
    """Потолок по умолчанию и итог месяца по общему и своим ключам."""
    return _бюджет(s)


@router.put("/shared-budget", operation_id="admin_set_shared_budget",
            summary="Set the default cap on the shared key",
            description=(
                "Sets the default monthly cap in US dollars on the shared "
                "provider key. A cap set on a person's card is stronger. "
                "400 invalid_value, 403 forbidden."))
def поставить_бюджет(тело: SharedBudgetIn, s: SessionDep,
                     user: CurrentUser) -> dict:
    """Поставить потолок по умолчанию. Ответ — то же, что у `GET`."""
    from ..runs import spend

    spend.поставить_потолок_по_умолчанию(s, тело.default_cap_usd, by=user.id)
    return _бюджет(s)


@router.get("/users/{user_id}/llm-usage", operation_id="admin_user_llm_usage",
            summary="A person's provider spend by month and by job",
            description=(
                "What one person spent at the provider: per calendar month for "
                "the last `months` months, own key and shared key apart, and "
                "the latest jobs that called a model with their tokens, "
                "dollars, model and key source. 404 not_found, "
                "403 forbidden."))
def расход_человека(user_id: str, s: SessionDep,
                    months: int = Query(12, ge=1, le=36),
                    limit: int = Query(50, ge=1, le=500)) -> dict:
    """История расхода одного человека — для карточки в админке."""
    from ..accounts.models import User
    from ..runs import spend

    человек = s.get(User, user_id)
    if человек is None:
        raise ApiError(NOT_FOUND, "User not found", 404, where="path.user_id")
    return {"user_id": человек.id, "summary": spend.сводка(s, человек),
            "months": spend.по_месяцам(s, человек.id, months=months),
            "jobs": spend.последние(s, человек.id, limit=limit)}


# ── карточка человека, удаление, файлы ───────────────────────────────────────


class UserDeleteIn(BaseModel):
    """Тело `DELETE /api/admin/users/{id}`: почта человека как подтверждение."""

    confirm_email: str = Field(max_length=320,
                               description="The person's email, typed to confirm")


def _в_оба(request, kind, **поля):
    from ..accounts.service import событие as в_оба_журнала

    в_оба_журнала(request, kind, **поля)


@router.get("/users/{user_id}", operation_id="admin_get_user",
            summary="One person: card, sessions, keys, works and jobs",
            description=(
                "The person card as in the list, plus sessions, API tokens "
                "(prefix only), provider keys (last four characters), "
                "workspaces, works with their size on disk, report templates "
                "and the latest jobs. 404 not_found, 403 forbidden."))
def человек_целиком(user_id: str, request: Request, s: SessionDep) -> dict:
    from . import users

    settings = request.app.state.settings
    человек = users.человек(s, user_id)
    return {"user": _карточка(s, settings, человек),
            **users.подробно(s, settings, человек)}


@router.post("/users/{user_id}/sessions/revoke",
             operation_id="admin_revoke_user_sessions",
             summary="Sign a person out everywhere",
             description=("Revokes every live session of the person. API "
                          "tokens are left alone. 404 not_found, 403 forbidden."))
def выйти_везде(user_id: str, request: Request, s: SessionDep,
                admin_user: CurrentUser) -> dict:
    from . import users
    from .models import SESSIONS_REVOKED_BY_ADMIN

    человек = users.человек(s, user_id)
    сколько = users.отозвать_сессии(s, человек)
    _в_оба(request, SESSIONS_REVOKED_BY_ADMIN, user=человек.id,
           by=admin_user.id, sessions=сколько)
    return {"revoked": сколько}


@router.delete("/users/{user_id}", operation_id="admin_delete_user",
               summary="Delete a person and everything they own",
               description=(
                   "Deletes the person's works, workspaces (with the works of "
                   "others in them), templates, jobs, keys, tokens, sessions "
                   "and notifications, and their files on disk. Provider "
                   "spend records are kept and stay attached to an anonymous "
                   "account record without email, nickname or password. "
                   "`confirm_email` must equal the person's email. "
                   "400 cannot_delete_self, 400 confirmation_mismatch, "
                   "409 user_busy (running jobs were asked to stop and the "
                   "account was blocked; retry shortly), 404 not_found, "
                   "403 forbidden."))
def удалить_человека(user_id: str, тело: UserDeleteIn, request: Request,
                     s: SessionDep, admin_user: CurrentUser) -> dict:
    from . import users
    from .models import USER_DELETED_BY_ADMIN

    settings = request.app.state.settings
    человек = users.человек(s, user_id)
    users.проверить_удаление(человек, by=admin_user,
                             confirm_email=тело.confirm_email)
    работают = users.занят(s, человек)
    if работают:
        # Отказ откатил бы сессию запроса, а отмена и блокировка нужны сразу.
        человек.blocked_at = человек.blocked_at or now()
        users.отозвать_сессии(s, человек)
        s.commit()
        raise ApiError(users.USER_BUSY,
                       f"{работают} job(s) still running; they were asked to "
                       "stop, retry in a moment", 409, where="path.user_id")
    итог = users.удалить(s, settings, человек, by=admin_user,
                         confirm_email=тело.confirm_email)
    каталоги = итог.pop("_dirs")
    _в_оба(request, USER_DELETED_BY_ADMIN, user=человек.id, by=admin_user.id,
           rows=sum(итог["removed"].values()),
           others_projects=итог["others_projects"])
    s.commit()
    users.снести_каталоги(каталоги)
    return {"deleted": True, "user_id": человек.id, **итог}


@router.get("/users/{user_id}/files", operation_id="admin_user_files",
            summary="A person's files on disk",
            description=(
                "Every regular file in the person's storage: materials, "
                "built artifacts, uploads waiting for parsing, report "
                "templates, the avatar and internal project files. Paths are "
                "relative to the person's storage. 404 not_found, "
                "403 forbidden."))
def файлы_человека(user_id: str, request: Request, s: SessionDep) -> dict:
    from . import users

    человек = users.человек(s, user_id)
    return {"user_id": человек.id,
            **users.файлы(s, request.app.state.settings, человек)}


@router.get("/users/{user_id}/files/download",
            operation_id="admin_user_file_download",
            summary="Download one of a person's files",
            description=("Always an attachment with octet-stream type. "
                         "400 invalid_path, 404 not_found, 403 forbidden."))
def скачать_файл(user_id: str, request: Request, s: SessionDep,
                 admin_user: CurrentUser,
                 path: str = Query(max_length=1024,
                                   description="Path from GET …/files")):
    from fastapi.responses import FileResponse

    from ..materials.upload import заголовок_имени
    from . import users
    from .models import ADMIN_FILE_DOWNLOADED

    settings = request.app.state.settings
    человек = users.человек(s, user_id)
    полный, отн = users.путь_файла(settings, человек, path)
    _в_оба(request, ADMIN_FILE_DOWNLOADED, user=человек.id, by=admin_user.id,
           path=отн)
    return FileResponse(полный, media_type="application/octet-stream",
                        headers={"Content-Disposition": заголовок_имени(
                                     users.имя_для_скачивания(s, settings, человек, отн)),
                                 "X-Content-Type-Options": "nosniff",
                                 "Cache-Control": "no-store"})


@router.delete("/users/{user_id}/files", status_code=204,
               operation_id="admin_user_file_delete",
               summary="Delete one of a person's files",
               description=("Removes the file from disk. Project indexes that "
                            "named it are not rewritten. 400 invalid_path, "
                            "404 not_found, 403 forbidden."))
def удалить_файл(user_id: str, request: Request, s: SessionDep,
                 admin_user: CurrentUser,
                 path: str = Query(max_length=1024,
                                   description="Path from GET …/files")) -> Response:
    import os

    from . import users
    from .models import ADMIN_FILE_DELETED

    человек = users.человек(s, user_id)
    полный, отн = users.путь_файла(request.app.state.settings, человек, path)
    os.unlink(полный)
    users.снести_спутники(полный, отн)
    _в_оба(request, ADMIN_FILE_DELETED, user=человек.id, by=admin_user.id,
           path=отн)
    return Response(status_code=204)


@router.get("/users/{user_id}/files/archive",
            operation_id="admin_user_files_archive",
            summary="All of a person's files as one zip",
            description=("The person's storage as it is on disk, zipped. "
                         "404 not_found, 403 forbidden."))
def архив_файлов(user_id: str, request: Request, s: SessionDep,
                 admin_user: CurrentUser):
    import os

    from fastapi.responses import FileResponse
    from starlette.background import BackgroundTask

    from . import users
    from .models import ADMIN_FILES_ARCHIVED

    человек = users.человек(s, user_id)
    путь = users.собрать_архив(request.app.state.settings, человек)
    _в_оба(request, ADMIN_FILES_ARCHIVED, user=человек.id, by=admin_user.id,
           bytes=os.path.getsize(путь))
    return FileResponse(путь, media_type="application/zip",
                        filename=f"koritsu-user-{человек.id[:8]}.zip",
                        headers={"Cache-Control": "no-store"},
                        background=BackgroundTask(os.unlink, путь))


__all__ = ["router", "require_admin", "UserPatchIn", "UserCreateIn",
           "SharedBudgetIn", "SharedKeyIn", "FORBIDDEN", "SHARED_KEY_SET", "SHARED_KEY_REVOKED"]
