"""shared_models — модели общего ключа на выбор; модель у реплики чата.

Таблица `shared_models`: какие модели общего ключа поставщика владелец
разрешил людям, какая из них по умолчанию и почём (цена пусто — как у
пресета). Пустая таблица означает «как до неё»: модель общего ключа берётся
из `shared_keys.model` (`api/keys/models.py`, `SharedModel`).

Столбец `report_chat_messages.model`: какой моделью ответил агент (или какую
выбрал человек для своей реплики). Пусто у всех прежних реплик — законно.

Revision ID: c8e4b6d21a57
Revises: a3c7d2e91f40
Create Date: 2026-12-15
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'c8e4b6d21a57'
down_revision = 'a3c7d2e91f40'
branch_labels = None
depends_on = None

ID_LEN = 36
PROVIDER_MAX = 64
MODEL_MAX = 128
LABEL_MAX = 128


def upgrade() -> None:
    op.create_table(
        'shared_models',
        sa.Column('provider', sa.String(length=PROVIDER_MAX), nullable=False),
        sa.Column('model', sa.String(length=MODEL_MAX), nullable=False),
        sa.Column('label', sa.String(length=LABEL_MAX), server_default='',
                  nullable=False),
        sa.Column('input_per_mtok', sa.Float(), nullable=True),
        sa.Column('cache_read_per_mtok', sa.Float(), nullable=True),
        sa.Column('output_per_mtok', sa.Float(), nullable=True),
        sa.Column('enabled', sa.Boolean(), nullable=False),
        sa.Column('is_default', sa.Boolean(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_shared_models')),
        sa.UniqueConstraint('provider', 'model',
                            name='uq_shared_models_provider_model'),
    )
    with op.batch_alter_table('report_chat_messages', schema=None) as batch_op:
        batch_op.add_column(sa.Column('model', sa.String(length=MODEL_MAX),
                                      nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('report_chat_messages', schema=None) as batch_op:
        batch_op.drop_column('model')
    op.drop_table('shared_models')
