"""
keys — ключи поставщиков: свой ключ человека, общий ключ службы и выбранная модель.

Свой ключ лежит на диске
зашифрованным секретом сервера, расшифровывается только в момент вызова
поставщика, никогда не пишется в журнал и не отдаётся клиенту — человек видит
последние четыре знака. У кого своего ключа поставщика нет, тот работает на
общем ключе службы, если владелец завёл такой в админке: хранится он так же, а
наружу не уходит и хвостом — четыре знака видит только админка.

    таблицы  model_keys        id, user_id, provider, ciphertext, last4,
                               model, created_at, updated_at, revoked_at
             shared_keys       id, provider, ciphertext, last4, model,
                               created_by, created_at, updated_at, revoked_at
    схема    HKDF-SHA256(settings.secret, соль пакета) → Fernet, метка `v1:`
    маршруты /api/keys         список, поставщики, завести, отозвать
             /api/admin/shared-keys   общие ключи (`admin/routes.py`)

Функции, которые нужны соседям:

    keys.secret_for(session, settings, user_id, provider) -> str | None
        свой ключ текстом, и только свой (мост доски берёт его).

    keys.resolve_key_source(settings, session, user_id, provider)
            -> tuple[str | None, str]
        чем платим и чьё это: (ключ, "own" | "shared"), иначе (None, "none").

    keys.resolve_key(settings, session, user_id, provider) -> str | None
        то же без источника.

    keys.model_for(session, user_id, provider, source) -> str
        какой моделью пойдёт прогон при этом источнике; пусто — пресет.

Расшифровка — одна функция на оба вида ключей (`service._расшифровать`).

Правило, которое этот подпакет держит и за всех остальных: **ключ не попадает в
журнал ни в каком виде** — ни текстом, ни шифртекстом, ни куском. Сообщения об
ошибках здесь называют поставщика и идентификатор строки, но никогда не
показывают содержимое; на это есть тест, а не обещание.
"""
from .crypto import КлючНеЧитается, зашифровать, расшифровать, хвост
from .models import ModelKey, SharedKey
from . import catalog
from .service import (add_key, check_provider, has_key, list_keys,
                      list_shared_keys, model_for, model_of, model_providers,
                      providers, resolve_key, resolve_key_source, revoke,
                      revoke_shared_key, secret_for, set_model,
                      set_shared_key, shared_secret, source_of)
from .routes import router

__all__ = ["ModelKey", "SharedKey", "router", "secret_for", "resolve_key",
           "resolve_key_source", "source_of", "has_key", "shared_secret",
           "add_key", "revoke", "list_keys", "providers", "model_providers",
           "model_of", "model_for", "set_model", "catalog", "check_provider",
           "list_shared_keys", "set_shared_key", "revoke_shared_key",
           "зашифровать", "расшифровать", "хвост", "КлючНеЧитается"]
