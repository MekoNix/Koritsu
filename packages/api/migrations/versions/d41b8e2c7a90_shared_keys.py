"""shared_keys — общий ключ службы по поставщику, заведённый в админке.

Общий ключ возвращается после 2.0.0b4.1, но не туда, откуда ушёл. Раньше он
читался из окружения (`KORITSU_PROVIDER_KEY_<ПРЕСЕТ>`), и сменить его значило
править `.env` и перезапускать службу; теперь он строка базы, которую заводит,
меняет и отзывает владелец в админке. Переменная окружения по-прежнему не
читается ничем.

Строка устроена как `model_keys`: шифртекст тем же секретом
(`api/keys/crypto.py`), четыре последних знака, выбранная модель, отзыв вместо
удаления. Вместо `user_id` — `created_by`, кто из владельцев завёл: ключ
принадлежит службе, и с удалением аккаунта администратора он не уходит
(`ON DELETE SET NULL`).

**Живой ключ по поставщику один**, и держит это база, а не только код:
частичный уникальный индекс по `provider` среди строк без `revoked_at`.
Отозванные в индексе не участвуют, поэтому история смен копится свободно.
Частичные индексы понимают и SQLite, и PostgreSQL; условие записано для обоих.

Revision ID: d41b8e2c7a90
Revises: a7f31c9b2604
Create Date: 2026-12-14
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'd41b8e2c7a90'
down_revision = 'a7f31c9b2604'
branch_labels = None
depends_on = None

# Копии длин из `keys.models` и `ids`, а не импорт: миграция применяется той
# версией правил, при которой её написали.
ID_LEN = 36
PROVIDER_MAX = 64
CIPHERTEXT_MAX = 1024
MODEL_MAX = 128


def upgrade() -> None:
    op.create_table(
        'shared_keys',
        sa.Column('provider', sa.String(length=PROVIDER_MAX), nullable=False),
        sa.Column('ciphertext', sa.String(length=CIPHERTEXT_MAX),
                  nullable=False),
        sa.Column('last4', sa.String(length=8), nullable=False),
        sa.Column('model', sa.String(length=MODEL_MAX), nullable=False,
                  server_default=''),
        sa.Column('created_by', sa.String(length=ID_LEN), nullable=True),
        sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'],
                                name=op.f('fk_shared_keys_created_by_users'),
                                ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_shared_keys')),
    )
    with op.batch_alter_table('shared_keys', schema=None) as batch_op:
        batch_op.create_index(
            'ux_shared_keys_live_provider', ['provider'], unique=True,
            sqlite_where=sa.text('revoked_at IS NULL'),
            postgresql_where=sa.text('revoked_at IS NULL'))


def downgrade() -> None:
    with op.batch_alter_table('shared_keys', schema=None) as batch_op:
        batch_op.drop_index('ux_shared_keys_live_provider')
    op.drop_table('shared_keys')
