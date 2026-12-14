"""
service — проверка и приведение картинки к виду, который берёт DOCX.

Тип решают байты, а не имя и не `Content-Type` из запроса: Pillow обязан
узнать формат и раскодировать картинку целиком. Что получается на выходе:

* PNG — как есть;
* JPEG — как есть, если в нём нет EXIF; с EXIF — повёрнутым по метке
  ориентации (Word метку не читает, и фото с телефона легло бы набок) и
  перезаписанным без метаданных (координаты съёмки в отчёт не нужны);
* WEBP, GIF (первый кадр), BMP, TIFF — перекодируются в PNG: python-docx
  WEBP не знает, а остальное незачем держать в двух видах.

SVG и всё прочее — отказ `415`: SVG исполняет скрипты, а растеризовать чужую
разметку на сервере — отдельная поверхность атаки, которой здесь не нужно.
"""
from __future__ import annotations

import io
import warnings

from ..errors import ApiError

UNSUPPORTED_TYPE = "unsupported_type"
IMAGE_TOO_LARGE = "image_too_large"

# Потолок файла картинки. Меньше общего `file_max_bytes` не бывает: берётся
# наименьшее из двух.
ПРЕДЕЛ_БАЙТ = 10 * 1024 * 1024
# Потолок точек: PNG в килобайт может разворачиваться в гигабайт памяти
# («бомба распаковки»), и проверять это нужно до раскодирования.
ПРЕДЕЛ_ТОЧЕК = 40_000_000

ПРИНИМАЕМЫЕ = frozenset({"PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF", "MPO"})

PNG_МЕТКА = b"\x89PNG\r\n\x1a\n"
JPEG_МЕТКА = b"\xff\xd8\xff"


def _отказ_тип() -> ApiError:
    return ApiError(UNSUPPORTED_TYPE,
                    "Only PNG, JPEG, WEBP, GIF, BMP or TIFF images are accepted",
                    415, where="body.file")


def нормализовать(данные: bytes) -> tuple[bytes, int, int]:
    """Чужие байты → `(PNG или JPEG, ширина, высота)`. Отказ — `ApiError`."""
    from PIL import Image, ImageOps                           # noqa: PLC0415

    голова = данные[:1024].lstrip().lower()
    if голова.startswith(b"<") or b"<svg" in голова:
        raise _отказ_тип()
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        try:
            with Image.open(io.BytesIO(данные)) as im:
                формат = (im.format or "").upper()
                if формат not in ПРИНИМАЕМЫЕ:
                    raise _отказ_тип()
                w, h = im.size
                if w <= 0 or h <= 0 or w * h > ПРЕДЕЛ_ТОЧЕК:
                    raise ApiError(IMAGE_TOO_LARGE,
                                   f"Image is larger than {ПРЕДЕЛ_ТОЧЕК} pixels",
                                   413, where="body.file")
                im.load()                          # раскодировать целиком: битое — отказ
                if формат == "PNG" and данные.startswith(PNG_МЕТКА):
                    return данные, w, h
                if формат in ("JPEG", "MPO") and данные.startswith(JPEG_МЕТКА):
                    exif = im.getexif()
                    if not exif and формат == "JPEG":
                        return данные, w, h
                    im2 = ImageOps.exif_transpose(im)
                    if im2.mode not in ("RGB", "L"):
                        im2 = im2.convert("RGB")
                    out = io.BytesIO()
                    im2.save(out, "JPEG", quality=92, optimize=True)
                    return out.getvalue(), im2.size[0], im2.size[1]
                im.seek(0)
                кадр = im.copy()
                if кадр.mode not in ("RGB", "RGBA", "L", "LA"):
                    кадр = кадр.convert("RGBA")
                out = io.BytesIO()
                кадр.save(out, "PNG", optimize=True)
                return out.getvalue(), кадр.size[0], кадр.size[1]
        except ApiError:
            raise
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            raise ApiError(IMAGE_TOO_LARGE, "Image is too large", 413,
                           where="body.file") from None
        except Exception:                                      # noqa: BLE001
            # битый файл, незнакомый формат, сбой декодера — для клиента одно:
            # это не картинка, которую мы берём
            raise _отказ_тип() from None


def это_картинка(данные: bytes) -> bool:
    """Отдаётся ли такое как картинка: только PNG и JPEG, по первым байтам."""
    return данные.startswith(PNG_МЕТКА) or данные.startswith(JPEG_МЕТКА)


def тип(данные: bytes) -> str:
    return "image/png" if данные.startswith(PNG_МЕТКА) else "image/jpeg"
