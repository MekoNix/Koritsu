"""
Маршруты аккаунтов: `/api/auth/…` — вход в службу для человека с браузером.

Роутер без префикса `/api`: его несёт вход сайта (`routes.site`). Внешнего входа
(`/api/v1/`) у аккаунтов нет и не будет — скрипт входит Bearer-токеном, а не
почтой с паролем.

    POST /auth/register          201  {"status": "confirmation_sent"}
    POST /auth/confirm           200  {"status": "confirmed"}
    POST /auth/login             200  {"user": {...}} + cookie koritsu_session
    POST /auth/logout            200  {"status": "ok"}
    POST /auth/logout-all        200  {"status": "ok"}
    GET  /auth/me                200  {"user": {...}, "admin_domain": "..."}
                                      (`admin_domain` — только админу, прочим "")
    PATCH /auth/me               200  {"user": {...}}
    POST /auth/me/avatar         200  {"user": {...}}  multipart, поле `file`
    DELETE /auth/me/avatar       200  {"user": {...}}
    GET  /users/{id}/avatar      200  image/png
    POST /auth/password/forgot   200  {"status": "reset_sent"}
    POST /auth/password/reset    200  {"status": "password_changed"}

**Что здесь важнее удобства — три правила.**

1. **Ответ регистрации не зависит от того, занята ли почта.** Тело и код —
   одни и те же, буква в букву. Иначе форма регистрации превращается в
   проверялку «есть ли у вас аккаунт на Koritsu», а список почт — в товар.
   По той же причине `/password/forgot` отвечает одинаково всегда.
2. **Пароль проверяется раньше, чем подтверждение почты.** Порядок наоборот
   сообщал бы «такая почта у нас есть, но не подтверждена» кому угодно, кто
   ввёл чужой адрес.
3. **Пароль не уезжает никуда, кроме argon2.** Ни в ответ, ни в журнал, ни в
   событие безопасности; тело запроса не пишет и каркас (`log.py`).

Формы запроса (`RegisterIn`, `LoginIn`, …) названы по-английски, а не как всё
остальное в проекте: их имена уезжают в OpenAPI и становятся именами типов в
клиенте сайта, а `Регистрация` в TypeScript — это имя, которое никто не
наберёт. Всё, что наружу не видно, остаётся по-русски.

**Коды бед** (коды и тексты по-английски):

    validation_failed    422  не почта, короткий пароль (проверка формы)
    rate_limited         429  лимит регистраций по IP; запертый перебором вход
    invalid_credentials  401  не та почта или не тот пароль
    email_not_confirmed  403  пароль верный, почта не подтверждена
    account_blocked      403  аккаунт заблокирован владельцем службы
    unauthenticated      401  нет годной сессии (`/me`, `/logout-all`)
    invalid_token        400  токена нет, он чужой или уже использован
    token_expired        400  токен был годен, но протух
    invalid_nickname     422  ник не той длины или не из тех знаков
    nickname_taken       409  такой ник уже занят (без учёта регистра)
    unsupported_type     400  аватар не PNG, не JPEG и не WebP
    file_too_large       413  аватар больше мегабайта
    not_found            404  своей картинки у этого человека нет
"""
from __future__ import annotations

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field, field_validator

from ..db import SessionDep, now
from ..errors import ApiError
from ..ids import check_id
from . import avatar, mail
from .models import CONFIRM, ENDPOINT_LEN, RESET, User
from .service import (EMAIL_NOT_CONFIRMED, INVALID_CREDENTIALS, NICK_LEN,
                      PASSWORD_MAX, PASSWORD_MIN, RATE_LIMITED, CurrentUser,
                      в_utc, взять_токен, выдать_токен, годная_почта,
                      заблокирован, занять_ник, заперт, захешировать,
                      ключ_ника, найти_по_почте, нормальная_почта,
                      отказать_заблокированному, отметить_неудачу,
                      отозвать_все, открыть_сессию, очистить_неудачи,
                      поставить_cookie, посчитать_регистрацию,
                      потратить_время_впустую, проверить_ник, проверить_пароль,
                      создать_пользователя, снять_cookie, событие,
                      текущая_сессия, требовать_свободный_ник)

router = APIRouter(prefix="/auth", tags=["auth"])

# Второй роутер того же пакета: картинка человека адресуется его
# идентификатором (`/api/users/<uuid>/avatar`), а не «мной». Под `/auth` она
# лежать не может — там всё про того, кто пришёл, а аватар спрашивают и про
# соседа по пространству. Тег общий: для читателя документа это по-прежнему
# аккаунты.
users_router = APIRouter(prefix="/users", tags=["auth"])

# Один и тот же ответ на «завёл нового» и «такая почта уже есть». Константой, а
# не двумя литералами: два литерала разойдутся на первой же правке текста, и
# разойдутся молча — тест на утечку сравнивает ответы целиком.
РЕГИСТРАЦИЯ_ПРИНЯТА = {"status": "confirmation_sent"}
# Подтверждение почты выключено (`KORITSU_EMAIL_CONFIRM=no`): аккаунт готов сразу.
РЕГИСТРАЦИЯ_ГОТОВА = {"status": "registered"}
СБРОС_ОТПРАВЛЕН = {"status": "reset_sent"}


# ── формы запроса ────────────────────────────────────────────────────────────

class _Почта(BaseModel):
    """Общее поле: почта приводится к нормальному виду прямо при разборе.

    Нормализация здесь, а не в обработчике, — чтобы к базе не было пути, на
    котором про неё забыли: `Ivan@X.RU ` и `ivan@x.ru` обязаны быть одним
    человеком.
    """

    email: str = Field(max_length=320)

    @field_validator("email")
    @classmethod
    def _почта(cls, значение: str) -> str:
        нормальная = нормальная_почта(значение)
        if not годная_почта(нормальная):
            raise ValueError("Not a valid email address")
        return нормальная


class RegisterIn(_Почта):
    """Регистрация. Длина пароля проверяется формой, а не обработчиком: беда
    формы уезжает клиенту с адресом поля (`where: body.password`).

    Ник — обязательное поле: именно он показывается
    вместо почты, и завести человека без него значит завести его безымянным.
    Границы и знаки ника формой НЕ проверяются намеренно: `422
    validation_failed` не отличить от беды в почте, а сайту нужен отдельный код
    `invalid_nickname`, чтобы показать подсказку под нужным полем. Форма здесь
    сторожит только длину строки — от тела запроса в мегабайт.
    """

    password: str = Field(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX)
    nickname: str = Field(max_length=NICK_LEN * 4)


class LoginIn(_Почта):
    """Вход. Длина пароля здесь **не** проверяется: старый пароль может быть
    короче нынешнего предела, и человеку надо дать войти и сменить его."""

    password: str = Field(max_length=PASSWORD_MAX)


class ForgotIn(_Почта):
    pass


class ConfirmIn(BaseModel):
    token: str = Field(max_length=256)


class ResetIn(ConfirmIn):
    password: str = Field(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX)


class ProfileIn(BaseModel):
    """Правка своего профиля: `PATCH /auth/me`.

    **Все поля необязательные, и это договор, а не удобство.** Тело правки
    описывает изменение, а не человека целиком: пропущенное поле означает «не
    трогать», а не «стереть». Поэтому же тут `None` — «поле не пришло», и ни
    одно поле не имеет `None` осмысленным значением.

    Форма нарочно расширяемая: сюда же дописываются настройки агента и модели
    по умолчанию (`default_endpoint`, `agent_overwrite`). Новое поле добавляется
    строкой здесь и строкой в `правка_профиля` — второго маршрута «поменять ещё
    одну мелочь профиля» заводить не надо.
    """

    nickname: str | None = Field(default=None, max_length=NICK_LEN * 4)
    # Умолчания панели агента (раздел настроек «Агент и модели»). Пресет —
    # имя из `llm.presets`; **пустая строка означает «сбросить»**, потому что
    # `None` здесь уже занято смыслом «поле не пришло», а «ничего не выбрано»
    # человеку выразить надо: он вправе вернуться к правилу сайта «свой ключ,
    # потом общий».
    default_endpoint: str | None = Field(
        default=None, max_length=ENDPOINT_LEN,
        description="Model preset to preselect; empty string clears it")
    agent_overwrite: bool | None = Field(
        default=None,
        description="Whether the agent may overwrite values edited by hand")


def пресет_по_умолчанию(сырое: str) -> str | None:
    """Имя пресета из тела правки → что класть в `users.default_endpoint`.

    Пустая строка — «сбросить выбор» (`None`), см. `ProfileIn`. Всё остальное
    проверяется тем же `keys.service.check_provider`, которым проверяется
    поставщик при заведении ключа: свой список пресетов здесь разошёлся бы с
    настройками моделей на первом же новом поставщике, и человек сохранил бы
    умолчание, которого не бывает. Отказ — `400 unknown_provider`.

    Импорт внутри функции: пакет ключей тянет `llm`, а этот модуль читается при
    сборке приложения — на уровне модуля вход в службу платил бы за это
    импортом движка моделей.
    """
    from ..keys.service import check_provider                   # noqa: PLC0415

    имя = (сырое or "").strip()
    if not имя:
        return None
    return check_provider(имя, where="body.default_endpoint")


# ── что мы рассказываем о человеке ───────────────────────────────────────────

def профиль(user: User) -> dict:
    """Пользователь наружу. Список полей закрыт намеренно.

    Чего здесь нет: `password_hash` (очевидно), `totp_secret` (второй фактор,
    отданный клиентом же, вторым фактором быть перестаёт) и `deleted_at`.
    Отдавать модель целиком через `from_attributes` было бы короче ровно до
    того дня, когда в таблицу допишут поле, — и оно уехало бы наружу само.

    `is_admin` здесь есть, и это не послабление. Правом он не заведует: доступ
    в админку решают её маршруты по колонке `users.is_admin` (`admin/routes.py`)
    и белый список адресов на прокси. Поле нужно интерфейсу, чтобы не рисовать
    страницу, за которую всё равно откажут: без него сайт вынужден пробовать
    админский маршрут «на отказ» — то есть просить 403 у каждого вошедшего
    просто чтобы узнать, кто он. Секрета в самом флаге нет: свой собственный
    признак админа человек и так узнаёт, зайдя по адресу.

    `nickname` — то имя, которым человека зовут на экране. Почта наружу тоже
    уезжает и уезжать обязана: свою собственную почту человек и так знает, а
    показывать её в настройках надо. Прячет её частично (`a***@mail.ru`)
    сайт — на дашборде и в профиле, где она никому, кроме хозяина, не нужна.
    """
    return {
        "id": user.id,
        "email": user.email,
        "nickname": user.nickname,
        "plan": user.plan,
        "email_confirmed": user.email_confirmed_at is not None,
        "totp_enabled": bool(user.totp_enabled),
        "is_admin": bool(user.is_admin),
        # Умолчания панели агента: сайт берёт их отсюда, а не из своего
        # хранилища в браузере, — иначе выбор человека жил бы в одной вкладке
        # и пропадал бы на втором устройстве.
        "default_endpoint": user.default_endpoint,
        "agent_overwrite": bool(user.agent_overwrite),
        # Своя картинка: **число замен**, а не адрес. Ноль — картинки нет, и
        # аватар рисует сайт из идентификатора. Адрес сайт складывает сам
        # (`/api/users/<id>/avatar?v=<число>`), потому что он же знает, под
        # каким префиксом пути живёт; отдавать его отсюда значило бы вписывать
        # настройку выката в карточку человека.
        "avatar_version": int(user.avatar_version or 0),
        "created_at": (в_utc(user.created_at) or now()).isoformat(),
    }


def домен_админки(request: Request, user: User) -> str:
    """Где живёт админка — админу; всем прочим пустая строка.

    Одной функцией на оба ответа, где это поле едет (`GET /auth/me` и
    `GET /bootstrap`): правило «кому показывать» записанное дважды однажды
    разойдётся, и утечёт имя через тот ответ, где его забыли.

    Пустая строка, а не отсутствие поля: форма ответа у всех одна, и по ней не
    видно, что у кого-то она другая. Для сайта пустое значение — «домена нет»
    (`web/src/lib/adminHost.ts`), то есть ровно то, что не-админу и надо
    думать.
    """
    if not getattr(user, "is_admin", False):
        return ""
    return request.app.state.settings.admin_domain


def _письмо(request: Request, user: User, s, purpose: str) -> None:
    """Выдать токен и отправить письмо со ссылкой (в dev — в журнал).

    Токен существует открытым ровно здесь и уезжает только в письмо: ни в
    ответ, ни в событие безопасности он не попадает.
    """
    settings = request.app.state.settings
    токен = выдать_токен(s, user, purpose)
    отправитель = mail.mailer_for(settings)
    if purpose == CONFIRM:
        ссылка = mail.confirm_link(settings, токен)
        отправитель.send(user.email, mail.CONFIRM_SUBJECT,
                         mail.confirm_body(ссылка))
    else:
        ссылка = mail.reset_link(settings, токен)
        отправитель.send(user.email, mail.RESET_SUBJECT,
                         mail.reset_body(ссылка))


# ── регистрация и подтверждение ──────────────────────────────────────────────

@router.post("/register", status_code=201, operation_id="register",
             summary="Register with email and password",
             description=(
                 "Creates an account and emails a confirmation link. The answer "
                 "is the same whether or not the address is already taken. "
                 "422 validation_failed, 429 rate_limited."))
def register(тело: RegisterIn, request: Request, s: SessionDep) -> dict:
    """Завести аккаунт и отправить письмо с подтверждением.

    Ответ один и тот же во всех трёх случаях — почта свободна, почта занята
    неподтверждённым аккаунтом, почта занята подтверждённым. Разный ответ был
    бы проверялкой чужих адресов (см. правило 1 в докстроке модуля).

    Письмо при этом отправляется не всегда: подтверждённому аккаунту оно
    незачем — человек и так может войти, а «кто-то пробовал зарегистрироваться
    под вашим адресом» не пишем (лишний повод для рассылки чужими руками).
    """
    посчитать_регистрацию(s, request, request.app.state.settings)

    # Ник проверяется ДО того, как мы посмотрели на почту, и без исключений для
    # своей же строки. Порядок здесь — часть правила 1, а не вкус: проверь мы
    # ник только на ветке «почты ещё нет», ответ стал бы разным для занятой и
    # свободной почты (201 против 409), то есть форма опять начала бы отвечать
    # на вопрос «есть ли у вас аккаунт». Занятость ника при этом секретом не
    # является: ники показываются участникам пространств, и узнать их можно и
    # не спрашивая. Цена — человек, который просит выслать письмо ещё раз со
    # своим же ником, получит `nickname_taken`; он и правда уже занят, им же.
    ник = проверить_ник(тело.nickname)
    требовать_свободный_ник(s, ключ_ника(ник))

    user = найти_по_почте(s, тело.email)
    if not request.app.state.settings.email_confirm:
        # Без подтверждения: аккаунт заводится подтверждённым, письма нет.
        # Ответ тот же и для занятой почты — проверялкой адресов он не станет.
        if user is None:
            user = создать_пользователя(s, тело.email, тело.password, ник)
            user.email_confirmed_at = now()
            событие(request, "registered", user=user.id)
        else:
            событие(request, "register_existing", user=user.id)
        return dict(РЕГИСТРАЦИЯ_ГОТОВА)
    if user is None:
        user = создать_пользователя(s, тело.email, тело.password, ник)
        _письмо(request, user, s, CONFIRM)
        событие(request, "registered", user=user.id)
    elif user.email_confirmed_at is None:
        # Письмо потерялось или протухло — шлём ещё раз. Прежний токен при этом
        # гасится (`выдать_токен`): два годных письма — два входа в аккаунт.
        _письмо(request, user, s, CONFIRM)
        событие(request, "register_repeat", user=user.id)
    else:
        событие(request, "register_existing", user=user.id)

    return dict(РЕГИСТРАЦИЯ_ПРИНЯТА)


@router.post("/confirm", operation_id="confirm_email",
             summary="Confirm an email address by token",
             description=(
                 "Confirms an email address by the token from the letter. No "
                 "session cookie is issued: the reader signs in afterwards. "
                 "400 invalid_token, 400 token_expired."))
def confirm(тело: ConfirmIn, request: Request, s: SessionDep) -> dict:
    """Подтвердить почту токеном из письма.

    Cookie здесь не выдаётся намеренно: ссылка из письма открывается в том
    браузере, который первым подвернулся (иногда — во встроенном браузере
    почтовой программы), и вход по факту перехода превращает пересланное письмо
    во вход в аккаунт. Человек подтверждает почту и входит сам.
    """
    токен = взять_токен(s, тело.token, CONFIRM)
    user = s.get(User, токен.user_id)
    if user is None or user.deleted_at is not None:
        raise ApiError("invalid_token", "Token is invalid or already used",
                       400, where="body.token")

    токен.used_at = now()
    if user.email_confirmed_at is None:
        user.email_confirmed_at = now()
    событие(request, "email_confirmed", user=user.id)
    return {"status": "confirmed"}


# ── вход и выход ─────────────────────────────────────────────────────────────

@router.post("/login", operation_id="login",
             summary="Sign in and receive a session cookie",
             description=(
                 "Checks the password and sets the session cookie. "
                 "401 invalid_credentials, 403 email_not_confirmed, "
                 "429 rate_limited."))
def login(тело: LoginIn, request: Request, response: Response,
          s: SessionDep) -> dict:
    """Войти: почта, пароль, подтверждённый аккаунт — и cookie сессии.

    Порядок проверок — часть защиты, а не вкус (см. правила 2 и 3 в докстроке
    модуля): замок перебора, потом пароль, и только потом подтверждение почты.

    **Блокировка проверяется после пароля** и по той же причине, что и
    подтверждение почты: сказать «этот аккаунт заблокирован» тому, кто пароля не
    знает, значило бы отвечать на вопрос «есть ли тут такой человек».
    """
    settings = request.app.state.settings
    нет = ApiError(INVALID_CREDENTIALS, "Invalid email or password", 401)

    user = найти_по_почте(s, тело.email)
    if user is None:
        # Считаем хеш и выбрасываем: иначе по времени ответа перебирается
        # список зарегистрированных почт, не зная ни одного пароля.
        потратить_время_впустую(тело.password)
        событие(request, "login_unknown_email")
        raise нет

    if заперт(user):
        событие(request, "login_locked", user=user.id)
        raise ApiError(RATE_LIMITED,
                       "Too many failed attempts, try again later", 429)

    if not проверить_пароль(user.password_hash, тело.password):
        отметить_неудачу(s, request, user)
        raise нет

    if заблокирован(user):
        # Тоже не неудача входа: пароль верный, и запирать перебором аккаунт,
        # который и так закрыт, незачем.
        событие(request, "login_blocked", user=user.id)
        отказать_заблокированному(user)

    if user.email_confirmed_at is None and settings.email_confirm:
        # Неудачей входа это не считаем: пароль верный, человек свой, и
        # запирать его аккаунт за неоткрытое письмо не за что.
        событие(request, "login_unconfirmed", user=user.id)
        raise ApiError(EMAIL_NOT_CONFIRMED,
                       "Confirm your email address first", 403)

    очистить_неудачи(user)
    сессия = открыть_сессию(s, user, request, settings)
    поставить_cookie(response, сессия, settings)
    событие(request, "login_ok", user=user.id, session=сессия.id)
    request.state.user_id = user.id
    return {"user": профиль(user)}


@router.post("/logout", operation_id="logout",
             summary="Sign out on this device",
             description=(
                 "Revokes this session and clears the cookie. Needs no "
                 "authentication and answers alike with or without a live "
                 "session."))
def logout(request: Request, response: Response, s: SessionDep) -> dict:
    """Погасить эту сессию и cookie.

    Аутентификации не требует и отвечает одинаково, была сессия или нет:
    «выйти» — действие, которое обязано удаваться всегда, в том числе когда
    сессия уже протухла. Отказ на выходе оставил бы человека с cookie, которую
    нечем убрать.
    """
    сессия = текущая_сессия(request, s)
    if сессия is not None:
        сессия.revoked_at = now()
        событие(request, "logout", user=сессия.user_id, session=сессия.id)
    снять_cookie(response, request.app.state.settings)
    return {"status": "ok"}


@router.post("/logout-all", operation_id="logout_all",
             summary="Sign out on every device",
             description=(
                 "Revokes every session of the signed-in user and clears the "
                 "cookie. 401 unauthenticated."))
def logout_all(me: CurrentUser, request: Request, response: Response,
               s: SessionDep) -> dict:
    """Выход со всех устройств — то, ради чего сессии лежат в базе."""
    отозвать_все(s, me)
    снять_cookie(response, request.app.state.settings)
    событие(request, "logout_all", user=me.id)
    return {"status": "ok"}


@router.get("/me", operation_id="get_current_user",
            summary="The signed-in user",
            description=(
                "Returns the account behind the session cookie, plus "
                "admin_domain: for an administrator, the host (with a "
                "non-default port, if any) the admin area lives on; an empty "
                "string for everyone else and when the admin area is not "
                "split off. 401 unauthenticated."))
def whoami(me: CurrentUser, request: Request) -> dict:
    """Кто вошёл. Первое, что спрашивает сайт при загрузке страницы.

    Рядом с профилем едет `admin_domain` — имя домена, на котором живёт
    админка (`KORITSU_ADMIN_DOMAIN`), или пустая строка, если домена нет.
    Поле не про человека, поэтому и лежит **рядом** с `user`, а не внутри:
    список полей профиля закрыт намеренно (см. `профиль`), и настройке машины
    там не место.

    Отдельного маршрута под него не заводится: это первый запрос всякой
    загрузки страницы, и сайту значение нужно ровно тогда — чтобы решить,
    показывать ли `/admin` здесь или увести на поддомен. Второй запрос за одной
    строкой был бы вторым кругом ожидания на каждой загрузке.

    **Имя получает только админ** (`домен_админки`), всем прочим — пустая
    строка, как будто админки не существует. Пускает внутрь не имя, а белый
    список адресов на прокси и флаг `users.is_admin`, но имя всё равно не для
    всех: без домена админка живёт на `IP:порт` той же машины, и этот порт —
    ровно то, чего чужой знать не должен. Сайту пустая строка не вредит: ссылку
    на админку он показывает только админу, а не-админа на `/admin` и так
    останавливает флаг `is_admin`, а не имя.
    """
    return {"user": профиль(me),
            "admin_domain": домен_админки(request, me)}


@router.patch("/me", operation_id="update_profile",
              summary="Update the signed-in user's profile",
              description=(
                  "Updates the profile of the signed-in user. Every field is "
                  "optional; a missing field is left alone. Returns the whole "
                  "profile. 401 unauthenticated, 409 nickname_taken, "
                  "422 invalid_nickname."))
def правка_профиля(тело: ProfileIn, me: CurrentUser, request: Request,
                   s: SessionDep) -> dict:
    """Поменять свой профиль: ник и умолчания панели агента.

    Ответ — весь профиль, а не одно изменённое поле: сайт держит `me` в кэше
    целиком, и отдать ему кусок значило бы заставить его спрашивать `GET /me`
    сразу после каждой правки.

    Сюда же дописываются поля соседей (`default_endpoint`,
    `agent_overwrite`): строка в `ProfileIn` и строка здесь. Отдельного
    маршрута на каждое поле профиля не заводить — их станет столько же,
    сколько полей.

    Смена ника не трогает ни сессии, ни почту: ник — это имя на экране, а не
    то, чем входят. Событие безопасности всё же пишется: «человек на экране
    зовётся иначе» — ровно то, чего не понять из журнала запросов.
    """
    if тело.nickname is not None:
        было = me.nickname
        стало = занять_ник(s, me, тело.nickname)
        if стало != было:
            событие(request, "nickname_changed", user=me.id)
    if тело.default_endpoint is not None:
        me.default_endpoint = пресет_по_умолчанию(тело.default_endpoint)
    if тело.agent_overwrite is not None:
        me.agent_overwrite = bool(тело.agent_overwrite)
    return {"user": профиль(me)}


# ── своя картинка ────────────────────────────────────────────────────────────

# Описание тела для OpenAPI: обработчик берёт `Request`, а не `UploadFile` (иначе
# файл принимается целиком до первой нашей строки, и предел в мегабайт
# опаздывает), поэтому форму запроса FastAPI из подписи не выведет. Без этих
# строк сгенерированный клиент сайта не знал бы, что у загрузки есть тело.
ТЕЛО_КАРТИНКИ = {
    "requestBody": {
        "required": True,
        "content": {"multipart/form-data": {"schema": {
            "type": "object",
            "properties": {"file": {"type": "string", "format": "binary"}},
            "required": ["file"]}}},
    }
}


@router.post("/me/avatar", operation_id="set_avatar",
             summary="Upload the signed-in user's avatar",
             description=(
                 "Takes a multipart form with a single 'file' field: a PNG, "
                 "JPEG or WebP image of at most 1 MB. The format is decided by "
                 "the leading bytes, never by the file name, and the picture is "
                 "re-encoded into a 256x256 PNG cropped to its centre, so only "
                 "pixels survive the upload. The name sent by the client is not "
                 "used at all. Returns the whole profile, with avatar_version "
                 "raised by one. 400 unsupported_type, 400 no_file, "
                 "401 unauthenticated, 413 file_too_large."),
             openapi_extra=ТЕЛО_КАРТИНКИ)
async def поставить_аватар(request: Request, me: CurrentUser,
                           s: SessionDep) -> dict:
    """Своя картинка вместо генеративного аватара.

    Приём — тем же способом, что у материалов и шаблонов
    (`materials.upload.принять_файл`): счётчик стоит на потоке, и первый
    килобайт сверх предела рвёт приём. Файл, принятый целиком и только потом
    измеренный, — это не заслон, а отчёт о том, что заслон опоздал.

    Имя файла, которое вернёт разборщик, здесь **не используется вовсе**: путь
    складывается из идентификатора аккаунта, а тип решают первые байты.
    Санитайзер содержимого — пересохранение картинки нашими руками
    (`avatar.перерисовать`), после которого от чужого файла остаются только
    пиксели.

    Файл ложится на диск раньше, чем растёт счётчик замен. Порядок наоборот
    оставлял бы после сбоя записи профиль, который обещает картинку, и 404 на
    её месте.

    В квоту аватар не входит: четверть мегабайта на аккаунт — это не место,
    которым распоряжается человек, а часть его карточки. Считать её значило бы
    объяснять человеку, почему картинка съела его материалы.

    Импорт соседа внутри функции: `accounts` — нижний подпакет службы и на
    уровне модуля про соседей не знает (см. шапку пакета).
    """
    from ..materials import upload                             # noqa: PLC0415

    settings = request.app.state.settings
    _, данные = await upload.принять_файл(request, avatar.ПРЕДЕЛ)
    картинка = avatar.перерисовать(данные)
    avatar.записать(settings, me.id, картинка)
    me.avatar_version = int(me.avatar_version or 0) + 1
    событие(request, "avatar_set", user=me.id)
    return {"user": профиль(me)}


@router.delete("/me/avatar", operation_id="delete_avatar",
               summary="Remove the signed-in user's avatar",
               description=(
                   "Deletes the uploaded picture and goes back to the avatar "
                   "generated from the account id. Answers the same whether or "
                   "not a picture was there. Returns the whole profile, with "
                   "avatar_version back to zero. 401 unauthenticated."))
def снять_аватар(request: Request, me: CurrentUser, s: SessionDep) -> dict:
    """Убрать свою картинку. Умолчание — генеративный аватар, и он вернётся.

    Отсутствие файла не отказ: человек просил, чтобы своей картинки не было, и
    после вызова её нет. Отказывать здесь значило бы объяснять человеку разницу
    между «убрал» и «уже было убрано», которой для него не существует.
    """
    avatar.снять(request.app.state.settings, me.id)
    me.avatar_version = 0
    событие(request, "avatar_removed", user=me.id)
    return {"user": профиль(me)}


@users_router.get("/{user_id}/avatar", operation_id="get_user_avatar",
                  summary="The avatar picture of a user",
                  description=(
                      "The PNG uploaded by that user, 256x256. Any signed-in "
                      "caller may ask: avatars are shown next to nicknames in "
                      "shared workspaces. A user without an uploaded picture "
                      "answers 404 - the interface draws the generated avatar "
                      "itself. Pass the avatar_version from the profile as v to "
                      "get a long-lived cached answer. 400 invalid_id, "
                      "401 unauthenticated, 404 not_found."),
                  response_class=Response)
def аватар_человека(user_id: str, me: CurrentUser, request: Request,
                    v: str | None = Query(
                        None, max_length=32,
                        description="avatar_version from the profile")
                    ) -> Response:
    """Картинка человека — любому вошедшему.

    Открыто всякому вошедшему намеренно: аватар стоит рядом с ником в списке
    участников пространства и в карточке работы, то есть ровно там, где ник и
    так виден. Секрета в картинке нет, а проверка «а состоите ли вы в одном
    пространстве» стоила бы запроса в базу на каждую картинку в списке.

    Своей картинки нет — `404`, и его же получает несуществующий человек:
    два разных ответа рассказывали бы любому вошедшему, какие идентификаторы
    заведены.

    Кэш зависит от того, назвали ли версию. С `?v=` адрес меняется при всякой
    замене, поэтому ответ можно держать год; без версии браузер обязан
    переспрашивать — иначе замена картинки не была бы видна самому человеку.
    """
    check_id(user_id, where="path.user_id")
    данные = avatar.прочитать(request.app.state.settings, user_id)
    if данные is None:
        raise ApiError("not_found", "This user has no uploaded avatar", 404,
                       where="path.user_id")
    return Response(
        content=данные, media_type="image/png",
        headers={
            "Cache-Control": ("private, max-age=31536000, immutable" if v
                              else "private, max-age=60"),
            # Тип мы знаем точно — мы сами его и записали, — но угадывать
            # браузеру всё равно запрещено: правило одно на все байты службы.
            "X-Content-Type-Options": "nosniff",
        })


# ── пароль ───────────────────────────────────────────────────────────────────

@router.post("/password/forgot", operation_id="forgot_password",
             summary="Ask for a password reset link",
             description=(
                 "Emails a password reset link. The answer is the same whether "
                 "or not the address is known."))
def forgot(тело: ForgotIn, request: Request, s: SessionDep) -> dict:
    """Отправить письмо со ссылкой сброса.

    Ответ одинаков всегда — есть такая почта или нет (правило 1). Здесь это
    важнее, чем в регистрации: форму «забыли пароль» никто не защищает капчей,
    и разный ответ проверял бы адреса пачками.
    """
    user = найти_по_почте(s, тело.email)
    if user is not None:
        _письмо(request, user, s, RESET)
        событие(request, "password_forgot", user=user.id)
    else:
        событие(request, "password_forgot_unknown")
    return dict(СБРОС_ОТПРАВЛЕН)


@router.post("/password/reset", operation_id="reset_password",
             summary="Set a new password by token",
             description=(
                 "Sets a new password by the token from the letter, revokes "
                 "every session and confirms the address. 400 invalid_token, "
                 "400 token_expired, 422 validation_failed."))
def reset(тело: ResetIn, request: Request, response: Response,
          s: SessionDep) -> dict:
    """Сменить пароль по токену из письма.

    Три вещи делаются заодно, и все три обязательны.

    * **Все сессии отзываются.** Пароль меняют, когда его увели; сессия, взятая
      старым паролем, переживает смену — и смена ничего не даёт.
    * **Почта считается подтверждённой.** Человек прочитал письмо по этому
      адресу — это ровно то, что проверяет подтверждение.
    * **Замок перебора снимается.** Иначе человек, которого только что заперли
      чужие попытки входа, сменил пароль и всё равно не может войти.
    """
    токен = взять_токен(s, тело.token, RESET)
    user = s.get(User, токен.user_id)
    if user is None or user.deleted_at is not None:
        raise ApiError("invalid_token", "Token is invalid or already used",
                       400, where="body.token")

    токен.used_at = now()
    user.password_hash = захешировать(тело.password)
    if user.email_confirmed_at is None:
        user.email_confirmed_at = now()
    очистить_неудачи(user)
    отозвать_все(s, user)
    снять_cookie(response, request.app.state.settings)
    событие(request, "password_reset", user=user.id)
    return {"status": "password_changed"}


__all__ = ["router", "users_router", "профиль", "домен_админки",
           "РЕГИСТРАЦИЯ_ПРИНЯТА",
           "СБРОС_ОТПРАВЛЕН"]
