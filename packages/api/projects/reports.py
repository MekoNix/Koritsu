"""
reports — отчёты работы: `/api/projects/{id}/reports`.

    GET    /api/projects/{id}/reports            200  отчёты работы (viewer)
    POST   /api/projects/{id}/reports            201  завести отчёт  (editor)
    POST   /api/projects/{id}/reports/{run_id}/body 200  документ без тегов → тег текста (editor)
    DELETE /api/projects/{id}/reports/{run_id}   204  снести отчёт   (editor)
    GET    /api/reports?workspace_id=<ws>        200  отчёты пространства (viewer)

Последний маршрут — лента всех отчётов пространства, из которой сделан главный
экран отчётов: человек видит написанное им сразу, без выбора работы. Он живёт
здесь же, а не в отдельном модуле, потому что отвечает на тот же вопрос — «что
такое отчёт и что показано на его карточке», — только сразу по всем работам.

**Отчётов в работе много.** У каждого свой бланк, свои значения тегов с
историей версий и свои сборки: титульный лист по одному ГОСТу, приложение по
другому, вторая глава третьим бланком. До этого у работы был один набор
значений, и второй отчёт в ней означал бы затирание первого.

**Отчёт — это запись журнала запусков (`module: "reports"`) и каталог документа
рядом с ней.** Второй таблицы не заводится: имя, номер, время и «кто завёл» уже
описаны журналом (`runs.py`), а всё, что принадлежит самому документу, лежит на
томе (`orchestrator.Project(path, report=<run_id>)` — каталог `reports/<id>/`).
Строка без каталога — законное состояние: так выглядят отчёты, заведённые до
появления второго документа, и читают их из корня работы, чтобы не потерять
написанное.

**Корневой документ принадлежит самой старой записи об отчёте.** Работа
существует до всяких отчётов: её заводят с бланком, в ней пишут значения и
собирают PDF. Поэтому первый отчёт работы забирает этот документ, а не заводит
пустой каталог рядом, — иначе написанное разом пропало бы с экрана, оставшись
целым на томе. Названный при этом бланк назначается корню тем же действием, что
и «собирать по этому бланку», то есть с сохранением значений тегов. Все
следующие отчёты получают свой каталог.

**Список чинит старые записи** по тому же правилу. Каталог документа заводится и
здесь, при чтении списка: журнал мог получить вторую запись об отчёте раньше,
чем появились каталоги, и тогда два отчёта смотрели бы в один и тот же набор
значений. Порядка вызовов правило не требует: корневой документ принадлежит
самой старой записи, каждая следующая получает свой каталог. Первый отчёт при
этом никуда не переезжает — его значения остаются там, где были записаны.

**В ленте два вида карточек.** Отчёт бывает собран шаблонным путём — бланк с
тегами, значения, сборка (`kind: "template"`), — а бывает написан из задания:
человек приносит условие и описание, а работу блоками строит агент
(`kind: "live"`). Второй носитель для этого не заводится: отчёт из задания — это
**решение** (`module: "kadai"`) внутри работы модуля `reports`, со своей папкой,
своим условием, своими пожеланиями и своим списком блоков; всё это у решения уже
есть, и третья таблица рядом описывала бы то же самое второй раз. На ленте они
стоят рядом, потому что человек искал бы их вместе: и то и другое — написанный
им отчёт.

Переезда корневого документа это не касается. Он принадлежит самой старой записи
**об отчёте** и трогает только записи модуля `reports`; решение живёт в
`kadai/<id>/` — свой список блоков, свой ход стадий, свои материалы, — и в корне
работы у него нет ничего. Отчёт из задания и первый шаблонный отчёт одной работы
не спорят ни за один файл.

**Первую страницу пишет тот, кто собрал документ.** У шаблонного отчёта это
задание `build`, у отчёта из задания — стадия «сборка» сценария; функция одна и
та же (`runs/handlers/build.запомнить_превью`), и картинка ложится в
`preview_artifact_id` той записи журнала, из которой прогон поставлен. Две
отрисовки отличались бы шириной или разрешением, и по карточке было бы видно,
каким путём сделан документ.

**Документ без тегов — не тупик.** Чистый лист, DOCX без единого `{{тега}}`,
оформленный образец без разметки — всё это законный вход. Такой документ
получает в конце абзац `{{текст:Текст отчёта}}` (`Project.ensure_body_tag`):
написанное в нём остаётся как есть, а текст отчёта — одно значение `markdown`,
которое пишут руками или агентом и которое собирается тем же путём, что всякий
тег. Делается это при заведении отчёта и при выборе бланка без тегов, а отчётам,
заведённым до этого, — по кнопке на их экране (`…/reports/{run_id}/body`).

**Удаление сносит документ, а не бланк.** Уходят значения, их версии и каталог
сборки этого отчёта; приложенный к работе бланк остаётся на полке, а артефакты —
на томе: артефакт адресуется содержимым и может стоять значением тега в соседнем
отчёте (то же правило, что у `DELETE …/runs/{run_id}`).

Коды отказа этого модуля:

    unauthorized    401  вошедшего нет
    invalid_id      400  идентификатор не uuid4
    bad_template    400  бланк не читается
    not_found       404  нет работы, нет отчёта, спрашивающий не участник
    forbidden       403  участник есть, роли мало
    in_trash        409  работа в корзине
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

import orchestrator
from orchestrator import kadai as сценарий

from ..db import SessionDep
from ..errors import ApiError, NOT_FOUND
from ..ids import check_id
from ..log import беды
from ..settings import Settings
from ..workspaces.deps import CurrentUser
from ..workspaces.service import EDITOR, VIEWER, iso, require_role
from .models import NAME_MAX, Project, ProjectRun
from .routes import BAD_TEMPLATE, доступный, настройки, открыть
from .runs import завести

router = APIRouter(prefix="/projects/{project_id}/reports", tags=["projects"])

# Отчёты всего пространства лежат под своим путём (`/api/reports`), а не под
# работой: работы в этом запросе нет вовсе. Роутер поэтому второй, а модуль
# тот же самый — правило «что такое отчёт» одно, и разносить его по двум
# файлам значило бы завести второе.
workspace_router = APIRouter(prefix="/reports", tags=["projects"])

# Модуль, записями которого журнал держит отчёты. Слово берётся у журнала, а не
# пишется здесь второй раз: разойтись им нельзя (`runs.проверить_модуль`).
МОДУЛЬ = "reports"


class ReportIn(BaseModel):
    """Тело создания отчёта: по какому бланку и как его звать."""

    template_id: str | None = Field(
        default=None,
        description=("One of the templates attached to this project "
                     "(GET /api/projects/{id}/templates). Without it the "
                     "first report of a project keeps the template the work "
                     "already has and any later report is started from a "
                     "blank document."))
    name: str = Field(
        default="", max_length=NAME_MAX,
        description=("What to call this report. Empty is fine: the interface "
                     "names it itself, from the module and n."))


class ReportOut(BaseModel):
    """Отчёт наружу: запись журнала плюс то, что видно на его карточке."""

    kind: Literal["template"] = Field(
        default="template",
        description=("Built the usual way: a template with tags, tag values "
                     "and a build"))
    id: str = Field(description="Run id of this report: the value of ?report=")
    project_id: str
    name: str = Field(description="Empty means the interface names it itself")
    n: int = Field(description="Which report of this project, from 1")
    user_id: str | None = None
    created_at: str | None = None
    preview_artifact_id: str | None = Field(
        default=None,
        description="First page of the built document, as a PNG artifact")
    template_name: str = Field(
        default="",
        description="Name of the template this report is built from, if known")
    tags: int = Field(default=0, description="How many tags its template has")


class LiveReportOut(BaseModel):
    """Отчёт из задания наружу: запись решения плюс то, чем его показывают.

    Полей меньше, чем у шаблонного отчёта, и это не пропуск: у отчёта из задания
    нет ни бланка, ни числа тегов — работа в нём это список блоков. Зато есть
    стадия и состояние прогона, которых не бывает у шаблонного: он не идёт
    сам, а заполняется по тегу.
    """

    kind: Literal["live"] = Field(
        default="live",
        description="Written from an assignment: a solution built in blocks")
    id: str = Field(
        description="Run id of the solution: the value of ?run= on /kadai routes")
    project_id: str
    name: str = Field(description="Empty means the interface names it itself")
    stage: str | None = Field(
        default=None, description="Stage it has got to, in Russian")
    state: str | None = Field(
        default=None,
        description="State of the work: running, waiting_user, done, failed")
    preview_artifact_id: str | None = Field(
        default=None,
        description="First page of the built document, as a PNG artifact")
    created_at: str | None = None
    updated_at: str | None = Field(
        default=None, description="When the journal entry last changed")


class WorkspaceReportOut(ReportOut):
    """Тот же отчёт, но названный вместе со своей работой.

    Список пространства смешивает отчёты разных работ в одну ленту, и без имени
    работы две «Главы 1» из разных курсовых на экране неразличимы. Имя
    приезжает вместе с отчётом, а не спрашивается по `project_id` отдельным
    запросом на карточку: это и был бы тот самый N+1, ради ухода от которого
    список собран одним маршрутом.
    """

    project_name: str = Field(
        default="", description="Name of the project this report belongs to")


class WorkspaceLiveReportOut(LiveReportOut):
    """Отчёт из задания, названный вместе со своей работой. Довод тот же."""

    project_name: str = Field(
        default="", description="Name of the project this report belongs to")


def карточка(запись: ProjectRun, *, бланк: str = "", тегов: int = 0) -> dict:
    return {"kind": "template", "id": запись.id,
            "project_id": запись.project_id,
            "name": запись.name, "n": int(запись.n),
            "user_id": запись.user_id, "created_at": iso(запись.created_at),
            "preview_artifact_id": запись.preview_artifact_id,
            "template_name": бланк, "tags": int(тегов)}


def живая_карточка(запись: ProjectRun, вид: orchestrator.Project) -> dict:
    """Решение работы карточкой ленты отчётов. → «отчёт из задания».

    Стадия и состояние читаются с тома (`orchestrator.kadai.status`), а не из
    карточки задания: работа переживает несколько прогонов, и после перезагрузки
    страницы карточки последнего может не быть вовсе. Стоит это одного чтения
    файла — ни модели, ни стадии.

    Пустой снимок — законное состояние: решение заводят раньше, чем запускают, и
    карточка «отчёт есть, работа не начата» верна.
    """
    снимок = сценарий.status(вид)
    return {"kind": "live", "id": запись.id, "project_id": запись.project_id,
            "name": запись.name, "stage": снимок.get("stage"),
            "state": снимок.get("state"),
            "preview_artifact_id": запись.preview_artifact_id,
            "created_at": iso(запись.created_at),
            "updated_at": iso(запись.updated_at)}


def живые(s, p: Project, проект: orchestrator.Project) -> list[dict]:
    """Отчёты из задания этой работы, старые сверху. Не тот модуль — пусто.

    Спрашивается объявленный модуль работы (`projects.module`), а не наличие
    решений на томе: решения бывают у всякой работы, а лентой **отчётов** они
    становятся только там, где человек их так и заводил. Работа модуля
    «Решения» с её задачами в ленте отчётов была бы чужой строкой.

    Каталоги решений здесь же и чинятся (`развести_решения`) — тем же способом,
    каким список отчётов чинит старые работы: без этого первое решение работы
    читалось бы из корня и показывало бы ход не свой.
    """
    if p.module != МОДУЛЬ:
        return []
    from ..modules.kadai.routes import (записи_решений,        # noqa: PLC0415
                                        развести_решения)

    строки = записи_решений(s, p.id)
    if not строки:
        return []
    развести_решения(проект, строки)
    return [живая_карточка(з, проект.for_solution(з.id)) for з in строки]


def записи(s, project_id: str) -> list[ProjectRun]:
    """Записи журнала об отчётах этой работы, старые сверху.

    Порядок — по времени и по номеру: он же определяет, какая запись владеет
    корневым документом (самая старая), и менять его отбором сортировки нельзя.
    """
    return list(s.scalars(
        select(ProjectRun)
        .where(ProjectRun.project_id == project_id,
               ProjectRun.module == МОДУЛЬ)
        .order_by(ProjectRun.created_at.asc(), ProjectRun.n.asc())))


def найти(s, project_id: str, run_id: str) -> ProjectRun:
    """Запись отчёта или `404`. Чужая и несуществующая отвечают одинаково."""
    запись = s.get(ProjectRun, check_id(run_id, where="path.run_id"))
    if (запись is None or запись.project_id != project_id
            or запись.module != МОДУЛЬ):
        raise ApiError(NOT_FOUND, "Report not found", 404, where="path.run_id")
    return запись


def развести(проект: orchestrator.Project, строки: list[ProjectRun]) -> None:
    """Дать каждой записи, кроме самой старой, свой каталог документа.

    Чинит работы, у которых журнал успел получить вторую запись об отчёте до
    появления каталогов: без этого два отчёта читали бы один набор значений и
    затирали бы друг друга. Самая старая запись остаётся в корне работы —
    переносить её значения незачем, они уже там, где записаны.

    Заводится документ по текущему бланку работы, а не по пустому: человек,
    нажавший «создать отчёт» на карточке работы, ждёт теги её бланка.
    Бланка нет — документ строится с нуля, как и работа без бланка.
    """
    for запись in строки[1:]:
        if есть_каталог(проект, запись.id):
            continue
        try:
            проект.create_report(запись.id, template=бланк_работы(проект),
                                 template_name=имя_бланка_работы(проект))
        except orchestrator.OrchestratorError:
            беды.exception("работа %s: документ отчёта %s не завёлся",
                           проект.path, запись.id)
            continue
        дописать_текст(проект, запись.id)


def дописать_текст(проект: orchestrator.Project, run_id: str = "") -> str:
    """Документу отчёта без тегов — тег «текст отчёта». → ключ или пустая строка.

    Беда здесь не роняет заведение отчёта: отчёт без тега текста — то, что было
    до этой правки, и у его экрана есть кнопка, которая попробует ещё раз.
    """
    try:
        return orchestrator.Project(проект.path, report=run_id).ensure_body_tag()
    except Exception:                                        # noqa: BLE001
        беды.exception("работа %s: тег текста отчёта %s не дописался",
                       проект.path, run_id)
        return ""


def есть_каталог(проект: orchestrator.Project, run_id: str) -> bool:
    """Есть ли у отчёта свой каталог документа."""
    return run_id in set(проект.reports())


def бланк_работы(проект: orchestrator.Project) -> bytes | None:
    """Байты бланка, по которому собирается корневой документ, или `None`."""
    try:
        return orchestrator.Project(проект.path).template()
    except orchestrator.OrchestratorError:
        return None


def имя_бланка_работы(проект: orchestrator.Project) -> str:
    """Имя для скачивания бланка корневого документа или пустая строка.

    Нужно документу, заведённому по бланку работы: байты у них одни, и имя
    бланка, под которым его принесли, переезжает вместе с байтами.
    """
    корень = orchestrator.Project(проект.path)
    return корень.artifact_name(str(корень.settings().get("template") or ""))


def бланк_отчёта(s, проект: orchestrator.Project, project_id: str,
                 run_id: str) -> tuple[str, int]:
    """Имя приложенного бланка этого отчёта и число тегов в нём.

    Имя ищется сличением артефакта бланка с `sha256` приложенных шаблонов — тем
    же способом, которым список бланков работы помечает выбранный
    (`templates.service.текущий_шаблон`). Отдельного поля «какой бланк у этого
    отчёта» в базе нет намеренно: правда о том, чем документ собирается, лежит
    в его `project.json`, и вторая запись рядом разошлась бы с ней при первой же
    смене бланка.
    """
    from ..templates import service as шаблоны                # noqa: PLC0415

    документ = orchestrator.Project(проект.path, report=run_id)
    try:
        свой = документ.template_origin()
    except orchestrator.OrchestratorError:
        return "", 0
    дописан = свой != документ.template_artifact()
    for шаблон in шаблоны.шаблоны_проекта(s, project_id):
        if шаблон.sha256 == свой:
            # Бланку без тегов дописан тег текста: тегов в документе больше,
            # чем в принесённом файле, и карточка называет настоящее число.
            return шаблон.name, (1 if дописан else 0) + int(шаблон.tags)
    try:
        return "", len(документ.manifest().tags)
    except orchestrator.OrchestratorError:
        return "", 0


@router.get("", operation_id="list_project_reports",
            response_model=list[ReportOut | LiveReportOut],
            summary="Reports of this project",
            description=(
                "Every report of the project, oldest first: what it is called, "
                "which template it is built from and the first page of what it "
                "built last. A project carries several reports, each with its "
                "own template and its own tag values; the id of a report is "
                "what the other routes take as `report`. `kind` says how a "
                "report is made: `template` is the usual way (a blank with "
                "tags and tag values), and `report` names it; `live` is a "
                "report written from an assignment, a solution built in blocks, "
                "and the `/kadai` routes take its id as `run`. Reports written "
                "from an assignment are listed only for projects of the "
                "`reports` module, after the templated ones. Viewer role. "
                "400 invalid_id, 404 not_found, 409 in_trash."))
def список(project_id: str, request: Request, s: SessionDep,
           user: CurrentUser) -> list[dict]:
    """Отчёты работы карточками. Пустой список — законное состояние новой работы.

    Отчёты из задания идут после шаблонных, а не вперемешку по времени: у
    шаблонных порядок — «который это отчёт работы», и вставлять между ними
    карточку другого вида значило бы сбить счёт, по которому человек их и
    различает. В общей ленте пространства порядок другой и по другой причине —
    см. `список_пространства`.
    """
    settings: Settings = настройки(request)
    p = доступный(s, user, project_id, VIEWER)
    проект = открыть(p, settings)
    строки = записи(s, p.id)
    развести(проект, строки)
    итог = []
    for запись in строки:
        бланк, тегов = бланк_отчёта(s, проект, p.id, запись.id)
        итог.append(карточка(запись, бланк=бланк, тегов=тегов))
    return итог + живые(s, p, проект)


@router.post("", status_code=201, operation_id="create_project_report",
             response_model=ReportOut,
             summary="Start a new report in this project",
             description=(
                 "Starts a report: a journal entry and a document with its own "
                 "manifest and its own tag values. The very first report of a "
                 "project takes over the document the work already has, so "
                 "everything written in it before reports existed stays "
                 "visible; every report after that gets its own document on "
                 "the volume. `template_id` names one of the templates "
                 "attached to the project: for the first report it becomes the "
                 "template of the work, the same way "
                 "POST /api/projects/{id}/templates/{tid}/use does, and tag "
                 "values are kept; without it the first report keeps whatever "
                 "template the work already had and a later report starts from "
                 "a blank document. Editor role. 400 bad_template, "
                 "400 invalid_id, 403 forbidden, 404 not_found, 409 in_trash."))
def завести_отчёт(project_id: str, тело: ReportIn, request: Request,
                  s: SessionDep, user: CurrentUser) -> dict:
    """Новый отчёт: запись журнала и документ под ней.

    **Первый отчёт работы забирает её корневой документ, а не заводит пустой.**
    Работа существует до всяких отчётов: её заводили с бланком, в ней уже писали
    значения, собирали PDF. Отдельный пустой каталог первому же отчёту означал
    бы, что всё написанное разом пропало с экрана — при том, что лежит оно на
    томе целым. Правило то же самое, по которому список чинит старые работы
    (`развести`): корневой документ принадлежит самой старой записи об отчёте.
    Отсюда и условие — записей об отчётах ещё нет, значит корень свободен.

    Бланк при этом назначается корню тем же действием, что и «собирать по этому
    бланку» (`templates.service.выбрать` → `Project.update_template`): новый
    манифест строится поверх старого, и значения тегов остаются на месте. Завести
    корню документ заново значило бы стереть их ради смены бланка.

    Все следующие отчёты получают свой каталог **всегда**, даже когда бланк не
    назван: документ без каталога — это документ в корне работы, то есть общий с
    первым отчётом, и молча свести два отчёта в один набор значений хуже, чем
    завести пустой документ.

    Удаление первого отчёта корневой документ не сносит (`drop_report` не
    находит каталога и ничего не делает), поэтому следующий заведённый отчёт
    снова забирает его вместе с написанным. Это то же правило, а не исключение
    из него: у работы один собственный документ, и принадлежит он самой старой
    записи об отчёте — какой бы она ни была.
    """
    from ..templates import service as шаблоны                # noqa: PLC0415

    settings: Settings = настройки(request)
    p = доступный(s, user, project_id, EDITOR)
    проект = открыть(p, settings)

    бланк_ид = (тело.template_id or "").strip()
    корень_свободен = not записи(s, p.id)

    данные: bytes | None = None
    if бланк_ид:
        # Только из приложенных: список приложенных и есть то, из чего
        # выбирают, — тот же довод, что у «собирать по этому бланку». Проверка
        # стоит до записи журнала: чужой бланк не должен оставлять за собой
        # строку о несостоявшемся отчёте.
        шаблон = шаблоны.приложенный(s, p.id, бланк_ид)
        if not корень_свободен:
            данные = шаблоны.байты(settings, шаблон)

    запись = завести(s, p, user, module=МОДУЛЬ, name=тело.name)
    if корень_свободен:
        # Каталога не заводим вовсе: документ этого отчёта — корень работы.
        # Бланк, если он назван, встаёт корню сменой бланка, а не новым
        # документом; не назван — корень остаётся при своём.
        if бланк_ид:
            шаблоны.выбрать(s, settings, p.id, проект.path, бланк_ид)
    else:
        try:
            проект.create_report(запись.id, template=данные,
                                 template_name=шаблон.name if данные else "")
        except orchestrator.OrchestratorError:
            # В тексте беды оркестратора бывает путь на томе — наружу он не
            # уезжает.
            беды.exception("работа %s: отчёт по бланку не завёлся", p.id)
            raise ApiError(BAD_TEMPLATE,
                           "Template cannot be used for this work", 400,
                           where="body.template_id") from None
    # Чистый лист и бланк без единого тега — тоже отчёт: документ получает тег
    # текста, и экран отчёта открывается с полем, а не с тупиком.
    дописать_текст(проект, запись.id)
    бланк, тегов = бланк_отчёта(s, проект, p.id, запись.id)
    return карточка(запись, бланк=бланк, тегов=тегов)


class BodyOut(BaseModel):
    """Ответ «документ без тегов получил тег текста»."""

    key: str = Field(description=("Key of the tag that holds the whole text of "
                                  "the report; empty when the document already "
                                  "had tags and nothing was added"))
    added: bool = Field(description="Whether the tag was added just now")


@router.post("/{run_id}/body", operation_id="add_report_body_tag",
             response_model=BodyOut,
             summary="Let a report without tags carry its whole text in one tag",
             description=(
                 "For a report whose document has no tags at all (a blank "
                 "document or a plain DOCX), appends one markdown tag at the "
                 "end of the document that holds the whole text of the "
                 "report. Everything already in the document stays as it is. "
                 "A document that has tags is left untouched and the answer "
                 "says nothing was added. Editor role. 400 invalid_id, "
                 "403 forbidden, 404 not_found, 409 in_trash."))
def тег_текста(project_id: str, run_id: str, request: Request, s: SessionDep,
               user: CurrentUser) -> dict:
    """Отчёту, заведённому до тега текста, — тот же тег по кнопке его экрана."""
    settings: Settings = настройки(request)
    p = доступный(s, user, project_id, EDITOR)
    запись = найти(s, p.id, run_id)
    проект = открыть(p, settings)
    try:
        ключ = orchestrator.Project(проект.path,
                                    report=запись.id).ensure_body_tag()
    except orchestrator.OrchestratorError:
        беды.exception("работа %s: тег текста отчёта %s не дописался",
                       p.id, запись.id)
        raise ApiError(BAD_TEMPLATE, "This report document cannot be read", 400,
                       where="path.run_id") from None
    return {"key": ключ, "added": bool(ключ)}


@router.delete("/{run_id}", status_code=204,
               operation_id="delete_project_report",
               summary="Delete one report of this project",
               description=(
                   "Removes a report: its journal entry, its tag values, their "
                   "version history and its build directory. The template it "
                   "was built from stays attached to the project, and "
                   "artifacts stay on the volume: an artifact is addressed by "
                   "its content and may be the value of a tag in another "
                   "report. Editor role. 400 invalid_id, 403 forbidden, "
                   "404 not_found, 409 in_trash."),
               response_class=Response)
def снести(project_id: str, run_id: str, request: Request, s: SessionDep,
           user: CurrentUser) -> Response:
    """Снести отчёт вместе с его документом."""
    settings: Settings = настройки(request)
    p = доступный(s, user, project_id, EDITOR)
    запись = найти(s, p.id, run_id)
    проект = открыть(p, settings)
    проект.drop_report(запись.id)
    s.delete(запись)
    s.flush()
    return Response(status_code=204)


@workspace_router.get("", operation_id="list_workspace_reports",
                     response_model=list[WorkspaceReportOut
                                         | WorkspaceLiveReportOut],
                     summary="Reports of every project in a workspace",
                     description=(
                         "Every report of every project of one workspace, "
                         "newest first, each named together with the project "
                         "it belongs to. `kind` says how a report is made: "
                         "`template` is a blank with tags and tag values, "
                         "`live` is a report written from an assignment: a "
                         "solution built in blocks, whose id the `/kadai` "
                         "routes take as `run`. Reports written from an "
                         "assignment are listed for projects of the `reports` "
                         "module. `workspace_id` is required: a list of "
                         "everything the caller can reach would show the "
                         "reports of one workspace while another one is open. "
                         "Projects in the trash are left out, and so are "
                         "projects with no reports at all. Viewer role. "
                         "400 invalid_id, 404 not_found, "
                         "422 validation_failed."))
def список_пространства(request: Request, workspace_id: str, s: SessionDep,
                        user: CurrentUser) -> list[dict]:
    """Отчёты всех работ пространства одной лентой, новые сверху.

    **Один запрос, а не по запросу на работу.** Экран отчётов показывает всё
    написанное человеком сразу, без предварительного выбора работы, и собирать
    эту ленту на стороне клиента значило бы список работ плюс запрос на каждую
    из них — то есть ответ, время которого растёт вместе с числом работ.

    Работы корзины пропущены: их не показывает и список работ, и отчёт из
    корзины на общем экране означал бы предложение открыть то, что удалено.

    Работа, каталога которой на томе нет, пропускается со строкой в журнале, а
    не роняет весь ответ отказом: одна испорченная работа не должна уносить с
    экрана отчёты всех остальных. У списка одной работы такого выбора нет —
    там эта работа и есть весь ответ.
    """
    settings: Settings = настройки(request)
    ws = require_role(s, user.id,
                      check_id(workspace_id, where="query.workspace_id"),
                      VIEWER, where="query.workspace_id")
    работы = s.scalars(
        select(Project)
        .where(Project.workspace_id == ws.id, Project.deleted_at.is_(None))
        .order_by(Project.created_at)).all()

    итог: list[dict] = []
    for p in работы:
        строки = записи(s, p.id)
        свои_решения = p.module == МОДУЛЬ
        if not строки and not свои_решения:
            # Каталог на томе не трогаем вовсе: у работы без отчётов ни читать,
            # ни чинить нечего.
            continue
        try:
            проект = открыть(p, settings)
        except ApiError:
            беды.exception("работа %s: каталога нет, отчёты пропущены", p.id)
            continue
        развести(проект, строки)
        for запись in строки:
            бланк, тегов = бланк_отчёта(s, проект, p.id, запись.id)
            итог.append({**карточка(запись, бланк=бланк, тегов=тегов),
                         "project_name": p.name})
        for карта in живые(s, p, проект):
            итог.append({**карта, "project_name": p.name})

    # Новые сверху: лента без выбора работы читается как «что я делал
    # последним», а не как история работы по порядку. Внутри одной секунды
    # порядок решает номер отчёта; у отчёта из задания номера нет вовсе — он
    # считается по решениям, а не по отчётам, и сравнивать эти два счёта
    # значило бы выдумать порядок там, где его нет.
    итог.sort(key=lambda к: (к["created_at"] or "", int(к.get("n") or 0)),
              reverse=True)
    return итог


__all__ = ["router", "workspace_router", "ReportIn", "ReportOut",
           "LiveReportOut", "WorkspaceReportOut", "WorkspaceLiveReportOut",
           "карточка", "живая_карточка", "живые", "записи", "найти", "развести",
           "МОДУЛЬ"]
