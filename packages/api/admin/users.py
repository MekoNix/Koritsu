"""
users — карточка человека в админке, его файлы на томе и удаление аккаунта.

**Удаление оставляет надгробие, а не пустоту.** Строка `users` остаётся, но без
почты, ника, пароля и прав (`deleted_at` и `blocked_at` стоят), а всё прочее —
работы, пространства, ключи, сессии, задания, уведомления — уходит из базы, и
каталог человека на томе сносится. Строки `llm_usage` остаются: это деньги
службы, и итог месяца не должен меняться задним числом. Их внешний ключ к
`users` — `CASCADE`, так что удалить саму строку значило бы унести и их;
надгробие держит ключ живым без миграции.

**Файлы — только внутри каталога человека.** Путь приходит от клиента
относительным, проверяется формой и затем `realpath` обязан остаться внутри
`users/<id>/`; символические ссылки не отдаются и не удаляются.
"""
from __future__ import annotations

import datetime
import json
import os
import shutil
import tempfile
import zipfile

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from ..db import Base, now
from ..errors import ApiError
from ..settings import Settings

NOT_FOUND = "not_found"
CANNOT_DELETE_SELF = "cannot_delete_self"
CONFIRMATION_MISMATCH = "confirmation_mismatch"
USER_BUSY = "user_busy"
INVALID_PATH = "invalid_path"

# Таблицы, чьи строки переживают удаление человека, хоть и ссылаются на него.
ОСТАЮТСЯ = frozenset({"users", "llm_usage", "security_events"})

СТЁРТЫЙ_ДОМЕН = "deleted.invalid"

ЗАДАНИЙ_В_КАРТОЧКЕ = 30


def iso(момент) -> str | None:
    return момент.isoformat() if момент is not None else None


def стёрт(user) -> bool:
    return (user.deleted_at is not None
            and (user.email or "").endswith("@" + СТЁРТЫЙ_ДОМЕН))


def человек(s: Session, user_id: str):
    from ..accounts.models import User

    user = s.get(User, str(user_id))
    if user is None:
        raise ApiError(NOT_FOUND, "User not found", 404, where="path.user_id")
    return user


# ── карточка ─────────────────────────────────────────────────────────────────

def подробно(s: Session, settings: Settings, user) -> dict:
    """Всё, что о человеке знает база, кроме секретов: для страницы карточки."""
    from ..accounts.models import UserSession
    from ..jobs.models import Job
    from ..keys.models import ModelKey
    from ..projects.models import Project
    from ..projects.service import dir_for, dir_size
    from ..templates.models import ReportTemplate
    from ..tokens.models import ApiToken
    from ..workspaces.models import Workspace, WorkspaceMember

    сейчас = now()
    сессии = [{
        "id": с.id, "created_at": iso(с.created_at),
        "last_seen_at": iso(с.last_seen_at), "expires_at": iso(с.expires_at),
        "revoked_at": iso(с.revoked_at), "user_agent": с.user_agent, "ip": с.ip,
        "active": с.revoked_at is None and _в_utc(с.expires_at) > сейчас,
    } for с in s.scalars(select(UserSession)
                         .where(UserSession.user_id == user.id)
                         .order_by(UserSession.last_seen_at.desc()).limit(100))]

    токены = [{
        "id": т.id, "name": т.name, "prefix": т.prefix,
        "scopes": list(т.scopes or []), "created_at": iso(т.created_at),
        "last_used_at": iso(т.last_used_at), "revoked_at": iso(т.revoked_at),
    } for т in s.scalars(select(ApiToken).where(ApiToken.user_id == user.id)
                         .order_by(ApiToken.created_at.desc()))]

    ключи = [к.to_dict() for к in s.scalars(
        select(ModelKey).where(ModelKey.user_id == user.id)
        .order_by(ModelKey.created_at.desc()))]

    имена_пространств = {}
    пространства = []
    for ws in s.scalars(select(Workspace).where(Workspace.owner_id == user.id)
                        .order_by(Workspace.created_at)):
        имена_пространств[ws.id] = ws.name
        участников = s.scalar(select(func.count()).select_from(WorkspaceMember)
                              .where(WorkspaceMember.workspace_id == ws.id)) or 0
        пространства.append({"id": ws.id, "name": ws.name, "personal": ws.personal,
                             "owner": True, "role": "owner",
                             "members": int(участников),
                             "deleted_at": iso(ws.deleted_at)})
    for ws, член in s.execute(
            select(Workspace, WorkspaceMember)
            .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
            .where(WorkspaceMember.user_id == user.id,
                   Workspace.owner_id != user.id)):
        имена_пространств[ws.id] = ws.name
        пространства.append({"id": ws.id, "name": ws.name, "personal": ws.personal,
                             "owner": False, "role": член.role,
                             "status": член.status, "members": None,
                             "deleted_at": iso(ws.deleted_at)})

    работы = []
    for p in s.scalars(select(Project).where(Project.owner_id == user.id)
                       .order_by(Project.created_at.desc())):
        работы.append({
            "id": p.id, "name": p.name, "module": p.module,
            "workspace_id": p.workspace_id,
            "workspace_name": имена_пространств.get(p.workspace_id),
            "created_at": iso(p.created_at), "updated_at": iso(p.updated_at),
            "deleted_at": iso(p.deleted_at),
            "bytes": dir_size(dir_for(settings, p.owner_id, p.id)),
        })

    чужие = чужие_работы(s, user.id)

    шаблоны = [{"id": т.id, "name": т.name, "bytes": int(т.bytes or 0),
                "created_at": iso(т.created_at)}
               for т in s.scalars(select(ReportTemplate)
                                  .where(ReportTemplate.user_id == user.id)
                                  .order_by(ReportTemplate.created_at.desc()))]

    задания = [{
        "id": j.id, "kind": j.kind, "status": j.status,
        "project_id": j.project_id, "spent_units": int(j.spent_units or 0),
        "created_at": iso(j.created_at), "finished_at": iso(j.finished_at),
    } for j in s.scalars(select(Job).where(Job.user_id == user.id)
                         .order_by(Job.created_at.desc())
                         .limit(ЗАДАНИЙ_В_КАРТОЧКЕ))]

    return {"sessions": сессии, "api_tokens": токены, "model_keys": ключи,
            "workspaces": пространства, "projects": работы,
            "others_projects_in_workspaces": len(чужие),
            "templates": шаблоны, "jobs": задания, "erased": стёрт(user)}


def _в_utc(момент):
    from ..accounts.service import в_utc

    return в_utc(момент) or datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)


def чужие_работы(s: Session, user_id: str) -> list:
    """Работы других людей в пространствах этого человека: уйдут вместе с ними."""
    from ..projects.models import Project
    from ..workspaces.models import Workspace

    свои = select(Workspace.id).where(Workspace.owner_id == user_id)
    return list(s.scalars(select(Project).where(Project.workspace_id.in_(свои),
                                                Project.owner_id != user_id)))


def отозвать_сессии(s: Session, user) -> int:
    from ..accounts.models import UserSession

    итог = s.execute(update(UserSession)
                     .where(UserSession.user_id == user.id,
                            UserSession.revoked_at.is_(None))
                     .values(revoked_at=now()))
    return int(итог.rowcount or 0)


# ── удаление ─────────────────────────────────────────────────────────────────

def занят(s: Session, user) -> int:
    """Сколько заданий человека сейчас работает. Работающим ставится отмена."""
    from ..jobs.models import RUNNING, Job

    работают = list(s.scalars(select(Job).where(Job.user_id == user.id,
                                                Job.status == RUNNING)))
    for j in работают:
        j.cancel_requested = True
    return len(работают)


def проверить_удаление(user, *, by, confirm_email: str) -> None:
    from ..accounts.service import нормальная_почта

    if user.id == by.id:
        raise ApiError(CANNOT_DELETE_SELF, "You cannot delete your own account",
                       400, where="path.user_id")
    if стёрт(user):
        raise ApiError(NOT_FOUND, "User not found", 404, where="path.user_id")
    if нормальная_почта(confirm_email or "") != нормальная_почта(user.email):
        raise ApiError(CONFIRMATION_MISMATCH,
                       "Type the person's email to confirm", 400,
                       where="body.confirm_email")


def удалить(s: Session, settings: Settings, user, *, by, confirm_email: str) -> dict:
    """Стереть человека. → что убрано и какие каталоги снести после коммита.

    Каталоги не сносятся здесь: сначала обязан пройти коммит, иначе отказ
    базы оставил бы строки, чьих файлов уже нет.
    """
    from ..accounts.service import захешировать, новый_токен
    from ..jobs.models import QUEUED, Job
    from ..projects.service import dir_for, user_dir

    проверить_удаление(user, by=by, confirm_email=confirm_email)

    каталоги = [user_dir(settings, user.id)]
    чужие = чужие_работы(s, user.id)
    каталоги += [dir_for(settings, p.owner_id, p.id) for p in чужие]

    # Ждущие задания не должны достаться воркеру между коммитом и уборкой.
    s.execute(update(Job).where(Job.user_id == user.id, Job.status == QUEUED)
              .values(cancel_requested=True))

    убрано: dict[str, int] = {}
    for таблица in reversed(Base.metadata.sorted_tables):
        if таблица.name in ОСТАЮТСЯ:
            continue
        for fk in таблица.foreign_keys:
            if fk.column.table.name != "users" or fk.ondelete != "CASCADE":
                continue
            итог = s.execute(delete(таблица).where(fk.parent == user.id))
            if итог.rowcount:
                убрано[таблица.name] = убрано.get(таблица.name, 0) + int(итог.rowcount)

    момент = now()
    hex_id = user.id.replace("-", "")
    user.email = f"deleted+{user.id}@{СТЁРТЫЙ_ДОМЕН}"
    user.nickname = "deleted"
    user.nickname_key = ("~" + hex_id)[:32]
    user.password_hash = захешировать(новый_токен())
    user.email_confirmed_at = None
    user.is_admin = False
    user.limits = {}
    user.default_endpoint = None
    user.avatar_version = 0
    user.totp_secret = None
    user.totp_enabled = False
    user.failed_logins = 0
    user.locked_until = None
    user.deleted_at = момент
    user.blocked_at = user.blocked_at or момент
    s.flush()
    return {"removed": убрано, "others_projects": len(чужие),
            "_dirs": каталоги}


def снести_каталоги(каталоги: list[str]) -> None:
    for путь in каталоги:
        shutil.rmtree(путь, ignore_errors=True)


# ── файлы ────────────────────────────────────────────────────────────────────

def _имена_материалов(каталог_проекта: str) -> dict[str, str]:
    """`materials/<id>` → имя, под которым файл принесли. Лучшее, что есть."""
    имена = {}
    корень = os.path.join(каталог_проекта, "materials")
    try:
        записи = os.listdir(корень)
    except OSError:
        return имена
    for mid in записи:
        try:
            with open(os.path.join(корень, mid, "meta.json"), encoding="utf-8") as f:
                имя = json.load(f).get("name")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(имя, str) and имя:
            имена[mid] = имя
    return имена


def _имена_артефактов(каталог_проекта: str) -> dict[str, str]:
    имена = {}
    корень = os.path.join(каталог_проекта, "artifacts", "names")
    try:
        записи = os.listdir(корень)
    except OSError:
        return имена
    for файл in записи:
        if not файл.endswith(".json"):
            continue
        try:
            with open(os.path.join(корень, файл), encoding="utf-8") as f:
                имя = json.load(f).get("name")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(имя, str) and имя:
            имена[файл[:-5]] = имя
    return имена


def _тип_содержимого(путь: str) -> str | None:
    """Что лежит в артефакте, по первым байтам: `docx`, `pdf`, `png`, … или `None`.

    Артефакт хранится под хэшем без расширения, и «собранный файл» на все
    случаи не говорит админу ничего.
    """
    try:
        with open(путь, "rb") as f:
            голова = f.read(512)
    except OSError:
        return None
    if голова.startswith(b"%PDF"):
        return "pdf"
    if голова.startswith(b"\x89PNG"):
        return "png"
    if голова.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if голова.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if голова.startswith(b"RIFF") and голова[8:12] == b"WEBP":
        return "webp"
    if голова.startswith(b"PK"):
        return "docx" if b"word/" in голова or b"[Content_Types]" in голова else "zip"
    текст = голова.lstrip()[:200].lower()
    if текст.startswith(b"<svg") or (текст.startswith(b"<?xml") and b"<svg" in голова.lower()):
        return "svg"
    if текст.startswith((b"{", b"[")):
        return "json"
    return None


def _сборки_работы(s: Session, project_id: str) -> dict[str, dict]:
    """Артефакт → какая сборка его положила: отчёт, когда, роль (docx/pdf/превью).

    По строкам заданий `build` — другой описи сборок нет. Новые сверху: у
    одинаковых байтов двух сборок подписью остаётся последняя.
    """
    from ..jobs.models import DONE, Job
    from ..projects.models import ProjectRun

    имена = {r.id: (r.name or "", r.n) for r in s.scalars(
        select(ProjectRun).where(ProjectRun.project_id == project_id))}
    итог: dict[str, dict] = {}
    for j in s.scalars(select(Job).where(Job.project_id == project_id,
                                         Job.kind == "build", Job.status == DONE)
                       .order_by(Job.finished_at.asc())):
        результат = j.result if isinstance(j.result, dict) else {}
        payload = j.payload if isinstance(j.payload, dict) else {}
        отчёт = str(payload.get("report") or payload.get("run_id") or "")
        имя, n = имена.get(отчёт, ("", None))
        общее = {"job_id": j.id, "report_id": отчёт or None,
                 "report_name": имя or None, "report_n": n,
                 "built_at": iso(j.finished_at or j.created_at)}
        роли = {str(a): вид for вид, a in (результат.get("artifacts") or {}).items() if a}
        if результат.get("preview"):
            роли[str(результат["preview"])] = "preview"
        for art, роль in роли.items():
            итог[art] = {**общее, "role": роль}
    return итог


def снести_спутники(полный: str, отн: str) -> None:
    """Удалённый артефакт уносит свои `names/<id>.json` и `notices/<id>.json`."""
    части = отн.split("/")
    if len(части) != 4 or части[0] != "projects" or части[2] != "artifacts":
        return
    каталог = os.path.dirname(полный)
    for папка in ("names", "notices"):
        путь = os.path.join(каталог, папка, f"{части[3]}.json")
        try:
            if os.path.isfile(путь) and not os.path.islink(путь):
                os.unlink(путь)
        except OSError:
            pass


def _вид(части: list[str]) -> str:
    if части[0] == "projects" and len(части) >= 3:
        раздел = части[2]
        return {"materials": "material", "artifacts": "artifact",
                "incoming": "upload"}.get(раздел, "internal")
    if части[0] == "templates":
        return "template"
    if части == ["avatar.png"]:
        return "avatar"
    return "internal"


def файлы(s: Session, settings: Settings, user) -> dict:
    """Все обычные файлы в каталоге человека, с подписью, откуда они."""
    from ..projects.models import Project
    from ..projects.service import user_dir
    from ..templates.models import ReportTemplate

    корень = user_dir(settings, user.id)
    работы = {p.id: p.name for p in s.scalars(
        select(Project).where(Project.owner_id == user.id))}
    шаблоны = {т.id: т.name for т in s.scalars(
        select(ReportTemplate).where(ReportTemplate.user_id == user.id))}
    подписи: dict[str, tuple[dict, dict]] = {}
    сборки: dict[str, dict[str, dict]] = {}

    итог = []
    всего = 0
    for каталог, подкаталоги, имена in os.walk(корень, followlinks=False):
        подкаталоги.sort()
        for имя in sorted(имена):
            полный = os.path.join(каталог, имя)
            if os.path.islink(полный):
                continue
            try:
                st = os.stat(полный)
            except OSError:
                continue
            отн = os.path.relpath(полный, корень).replace(os.sep, "/")
            части = отн.split("/")
            вид = _вид(части)
            # Спутники артефактов (`names/<id>.json` — имя для скачивания,
            # `notices/<id>.json` — замечания) — не файлы человека, а подписи:
            # имя из них уже стоит у самого артефакта.
            if вид == "artifact" and len(части) >= 5 and части[3] in ("names", "notices"):
                continue
            project_id = части[1] if части[0] == "projects" and len(части) > 2 else None
            подпись = None
            if project_id:
                if project_id not in подписи:
                    кп = os.path.join(корень, "projects", project_id)
                    подписи[project_id] = (_имена_материалов(кп), _имена_артефактов(кп))
                материалы, артефакты = подписи[project_id]
                if вид == "material" and len(части) >= 5 and части[4].startswith("source"):
                    подпись = материалы.get(части[3])
                elif вид == "artifact" and len(части) >= 4 and части[3] != "names":
                    подпись = артефакты.get(части[3])
            elif вид == "template":
                подпись = шаблоны.get(os.path.splitext(части[-1])[0])
            всего += st.st_size
            сборка = None
            тип = None
            if вид == "artifact" and len(части) == 4:
                тип = _тип_содержимого(полный)
                if project_id not in сборки:
                    сборки[project_id] = _сборки_работы(s, project_id)
                сборка = сборки[project_id].get(части[3])
            итог.append({
                "path": отн, "name": имя, "label": подпись, "kind": вид,
                "content_type": тип, "build": сборка,
                "size": st.st_size,
                "modified_at": datetime.datetime.fromtimestamp(
                    st.st_mtime, datetime.timezone.utc).isoformat(),
                "project_id": project_id,
                "project_name": работы.get(project_id) if project_id else None,
            })
    return {"files": итог, "total_bytes": всего}


def путь_файла(settings: Settings, user, путь: str) -> tuple[str, str]:
    """Относительный путь клиента → `(абсолютный, нормальный относительный)`."""
    from ..projects.service import user_dir

    сырой = str(путь or "").replace("\\", "/")
    части = [ч for ч in сырой.split("/") if ч not in ("", ".")]
    if (not части or len(сырой) > 1024 or "\x00" in сырой
            or any(ч == ".." for ч in части) or сырой.startswith("/")):
        raise ApiError(INVALID_PATH, "Invalid file path", 400, where="query.path")
    корень = os.path.realpath(user_dir(settings, user.id))
    полный = os.path.join(корень, *части)
    if (os.path.islink(полный) or not os.path.isfile(полный)
            or os.path.commonpath([корень, os.path.realpath(полный)]) != корень):
        raise ApiError(NOT_FOUND, "File not found", 404, where="query.path")
    return полный, "/".join(части)


def имя_для_скачивания(s: Session, settings: Settings, user, отн: str) -> str:
    """Имя файла в `Content-Disposition`: подпись, если есть, иначе своё."""
    свой = отн.rsplit("/", 1)[-1]
    for строка in файлы(s, settings, user)["files"]:
        if строка["path"] != отн:
            continue
        подпись = строка["label"]
        if not подпись:
            return свой
        расширение = os.path.splitext(свой)[1]
        if расширение and not подпись.lower().endswith(расширение.lower()):
            подпись += расширение
        return подпись
    return свой


def собрать_архив(settings: Settings, user) -> str:
    """Весь каталог человека одним zip во временном файле. Путь к нему."""
    from ..projects.service import user_dir

    корень = user_dir(settings, user.id)
    fd, путь = tempfile.mkstemp(prefix="koritsu-admin-", suffix=".zip")
    os.close(fd)
    try:
        with zipfile.ZipFile(путь, "w", zipfile.ZIP_DEFLATED) as z:
            for каталог, подкаталоги, имена in os.walk(корень, followlinks=False):
                подкаталоги.sort()
                for имя in sorted(имена):
                    полный = os.path.join(каталог, имя)
                    if os.path.islink(полный) or not os.path.isfile(полный):
                        continue
                    z.write(полный, os.path.relpath(полный, корень))
    except Exception:
        os.unlink(путь)
        raise
    return путь


__all__ = ["подробно", "удалить", "проверить_удаление", "снести_каталоги", "файлы", "путь_файла",
           "собрать_архив", "имя_для_скачивания", "отозвать_сессии", "занят", "человек", "стёрт",
           "CANNOT_DELETE_SELF", "CONFIRMATION_MISMATCH", "USER_BUSY",
           "INVALID_PATH", "NOT_FOUND"]
