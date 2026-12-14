"""
retention — у отчёта хранятся только последние сборки.

Каждая сборка кладёт в хранилище артефактов работы DOCX, PDF и картинку первой
страницы, и на отчёте, который собирают после каждой правки, каталог
`artifacts/` рос без конца — в квоту человека, за файлы, которых никто не
откроет. Поэтому после удачной сборки старшие сборки **того же отчёта**
убираются: остаются `СБОРОК_ХРАНИМ` последних, считая только что собранную.

**Где записаны сборки.** В строках `jobs` вида `build`: `payload.report` (или
`payload.run_id` у решения) говорит, чей это документ, `result.artifacts` и
`result.preview` — что легло в хранилище. Другой описи сборок нет, поэтому
сборка, чья строка задания уже убрана сроком хранения, сюда не попадает и
остаётся на томе — это безопасная сторона.

**Чего не трогаем никогда.** Артефакт адресуется содержимым (`artifact_id` —
хэш байтов), поэтому одни и те же байты бывают и старой сборкой, и чем-то
живым. Удаляется только тот артефакт, на который не ссылается ничто иное:

* артефакты оставленных сборок любого отчёта работы и текущей сборки;
* картинки карточек и артефакты записей журнала (`project_runs`);
* всё, что упомянуто в файлах работы вне `artifacts/`: значения тегов и
  блоков (`asset:<id>`, картинки, схемы, диаграммы), бланк документа и
  настройки (`project.json`, `manifest.json`, `reports/*`), прогоны;
* всё, что упомянуто в результатах и `payload` прочих заданий работы и в
  репликах студии (`report_chat_messages`);
* материалы — у них своё хранилище, сюда они не попадают вовсе.

Проверка ссылок — поиском строки идентификатора (16 hex-знаков) в тексте, а не
разбором форм: форм значений много и они растут, а лишний найденный «вхождением»
идентификатор стоит лишь неубранного файла.
"""
from __future__ import annotations

import json
import logging
import os

from sqlalchemy import select

беды = logging.getLogger("api.runs.retention")

# Сколько последних сборок одного отчёта хранится.
СБОРОК_ХРАНИМ = 3

# Файлы крупнее этого не читаются при поиске ссылок: значения и настройки —
# килобайты, а мегабайтный файл вне `artifacts/` — это чужое (материал, выгрузка).
_ЧИТАТЬ_ДО = 4 * 1024 * 1024
_ТЕКСТОВЫЕ = (".json", ".jsonl", ".md", ".txt", ".yaml", ".yml", ".csv", ".html")


def _чей(payload) -> str:
    payload = payload if isinstance(payload, dict) else {}
    return str(payload.get("report") or payload.get("run_id") or "").strip()


def _артефакты_сборки(result) -> set[str]:
    if not isinstance(result, dict):
        return set()
    итог = {str(a) for a in (result.get("artifacts") or {}).values() if a}
    if result.get("preview"):
        итог.add(str(result["preview"]))
    return итог


def _упомянутые_в_файлах(каталог: str, кандидаты: set[str]) -> set[str]:
    """Какие из кандидатов встречаются в текстовых файлах работы вне `artifacts/`."""
    найдено: set[str] = set()
    for корень, подкаталоги, имена in os.walk(каталог, followlinks=False):
        if os.path.abspath(корень) == os.path.abspath(каталог):
            подкаталоги[:] = [d for d in подкаталоги if d not in ("artifacts", "materials")]
        for имя in имена:
            путь = os.path.join(корень, имя)
            if not имя.endswith(_ТЕКСТОВЫЕ) and "." in имя:
                continue
            try:
                if os.path.islink(путь) or os.path.getsize(путь) > _ЧИТАТЬ_ДО:
                    continue
                with open(путь, encoding="utf-8", errors="ignore") as f:
                    текст = f.read()
            except OSError:
                continue
            for art in кандидаты - найдено:
                if art in текст:
                    найдено.add(art)
            if найдено == кандидаты:
                return найдено
    return найдено


def _упомянутые_в_базе(s, project_id: str, кандидаты: set[str],
                       кроме_заданий: set[str]) -> set[str]:
    from ..chat.models import ReportChatMessage
    from ..jobs.models import Job
    from ..projects.models import ProjectRun

    текст = []
    for r in s.scalars(select(ProjectRun).where(ProjectRun.project_id == project_id)):
        текст.append(f"{r.artifact_id or ''} {r.preview_artifact_id or ''}")
    for j in s.scalars(select(Job).where(Job.project_id == project_id)):
        if j.id in кроме_заданий:
            continue
        текст.append(json.dumps([j.payload, j.result], ensure_ascii=False, default=str))
    for m in s.scalars(select(ReportChatMessage)
                       .where(ReportChatMessage.project_id == project_id)):
        текст.append(json.dumps([m.result, m.decisions, m.focus], ensure_ascii=False,
                                default=str))
    всё = "\n".join(текст)
    return {art for art in кандидаты if art in всё}


def _снести(каталог_артефактов: str, art: str) -> int:
    """Артефакт и его спутники (`names/`, `notices/`). → сколько байт ушло."""
    ушло = 0
    for путь in (os.path.join(каталог_артефактов, art),
                 os.path.join(каталог_артефактов, "names", f"{art}.json"),
                 os.path.join(каталог_артефактов, "notices", f"{art}.json")):
        try:
            if os.path.isfile(путь) and not os.path.islink(путь):
                ушло += os.path.getsize(путь)
                os.unlink(путь)
        except OSError:
            беды.warning("уборка сборок: %s не удалился", путь)
    return ушло


def убрать_старые_сборки(s, *, project_id: str, каталог: str, чей: str,
                         текущее_задание: str, текущие: set[str],
                         хранить: int = СБОРОК_ХРАНИМ) -> list[str]:
    """Оставить у документа `чей` последние `хранить` сборок. → снесённые id.

    `каталог` — каталог работы на томе; `текущие` — артефакты только что
    собранного (его строка задания ещё не `done`, и в выборке её нет).
    """
    from ..jobs.models import DONE, Job

    сборки = [j for j in s.scalars(
        select(Job).where(Job.project_id == project_id, Job.kind == "build",
                          Job.status == DONE, Job.id != текущее_задание)
        .order_by(Job.finished_at.desc(), Job.created_at.desc()))]
    свои = [j for j in сборки if _чей(j.payload) == чей]
    # Текущая — первая из хранимых, отсюда `хранить - 1` прежних.
    лишние = свои[max(0, хранить - 1):]
    if not лишние:
        return []
    лишние_ид = {j.id for j in лишние}

    кандидаты: set[str] = set()
    for j in лишние:
        кандидаты |= _артефакты_сборки(j.result)
    защищены = set(текущие)
    for j in сборки:
        if j.id not in лишние_ид:
            защищены |= _артефакты_сборки(j.result)
    кандидаты -= защищены
    if кандидаты:
        кандидаты -= _упомянутые_в_базе(s, project_id, кандидаты,
                                        лишние_ид | {текущее_задание})
    if кандидаты:
        кандидаты -= _упомянутые_в_файлах(каталог, кандидаты)

    каталог_артефактов = os.path.join(каталог, "artifacts")
    снесено = []
    for art in sorted(кандидаты):
        if len(art) == 16 and all(c in "0123456789abcdef" for c in art):
            _снести(каталог_артефактов, art)
            снесено.append(art)
    # Строки заданий остаются (это история), но их артефактов больше нет:
    # помечаем, чтобы интерфейс не предлагал скачать пустоту.
    for j in лишние:
        if isinstance(j.result, dict) and not j.result.get("pruned"):
            j.result = {**j.result, "pruned": True}
    return снесено


__all__ = ["убрать_старые_сборки", "СБОРОК_ХРАНИМ"]
