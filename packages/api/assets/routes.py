"""routes — `POST/GET /api/projects/{id}/assets`. Доводы — в `__init__`."""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

import orchestrator

from ..db import SessionDep
from ..errors import ApiError, NOT_FOUND
from ..materials import service as материалы, upload
from ..materials.deps import РедакторПроекта, ЧитательПроекта
from ..modules.artifacts import проверить_ид
from . import service

router = APIRouter(prefix="/projects/{project_id}/assets", tags=["assets"])

ПРЕФИКС = "asset:"

ТЕЛО = {"requestBody": {"required": True, "content": {"multipart/form-data": {
    "schema": {"type": "object", "required": ["file"],
               "properties": {"file": {"type": "string", "format": "binary"}}}}}}}


def карточка(asset_id: str, w: int, h: int, size: int) -> dict:
    return {"id": asset_id, "src": ПРЕФИКС + asset_id, "width": w, "height": h,
            "bytes": size}


@router.post("", status_code=201, operation_id="upload_asset",
             summary="Upload an image for the report",
             description=(
                 "Accepts an image (multipart field `file`): PNG, JPEG, WEBP, "
                 "GIF, BMP or TIFF, checked by content; SVG is refused. WEBP, "
                 "GIF, BMP and TIFF are converted to PNG. Answers with `src` "
                 "(`asset:<id>`) to put into markdown as "
                 "`![caption](asset:<id>){width=60}`. Editor role. "
                 "400 no_file, 403 forbidden, 404 not_found, 413 file_too_large, "
                 "413 image_too_large, 413 quota_exceeded, 415 unsupported_type."),
             openapi_extra=ТЕЛО)
async def загрузить(request: Request, s: SessionDep,
                    проект: РедакторПроекта) -> dict:
    settings = request.app.state.settings
    предел = min(int(settings.file_max_bytes), service.ПРЕДЕЛ_БАЙТ)
    имя, данные = await upload.принять_файл(request, предел)

    def работа() -> dict:
        байты, w, h = service.нормализовать(данные)
        проект_ = материалы.открыть(проект)
        aid = orchestrator.artifact_id(байты)
        try:
            проект_.resolve_artifact(aid)
            уже = True                   # те же байты уже лежат: прибавки к квоте нет
        except orchestrator.OrchestratorError:
            уже = False
        if not уже:
            материалы.проверить_квоту(s, settings, проект.owner_id, len(байты))
        aid = проект_.put_artifact(байты, name="image", filename=имя)
        return карточка(aid, w, h, len(байты))

    return await run_in_threadpool(работа)


@router.get("/{asset_id}", operation_id="get_asset",
            summary="An image of the report",
            description=(
                "The bytes of a project image (PNG or JPEG) for display. "
                "Anything stored under this id that is not a raster image "
                "answers 404. Viewer role. 400 invalid_id, 404 not_found."),
            response_class=Response)
def показать(asset_id: str, проект: ЧитательПроекта) -> Response:
    проверить_ид(asset_id)
    try:
        данные = материалы.открыть(проект).resolve_artifact(asset_id)
    except orchestrator.OrchestratorError:
        данные = b""
    if not service.это_картинка(данные):
        raise ApiError(NOT_FOUND, "Asset not found", 404, where="path.asset_id")
    return Response(content=данные, media_type=service.тип(данные), headers={
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        # адрес по содержимому: те же байты навсегда, но чужим кэшам — нельзя
        "Cache-Control": "private, max-age=86400, immutable",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    })


__all__ = ["router", "карточка", "ПРЕФИКС"]
