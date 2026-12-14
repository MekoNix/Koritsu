"""llm_usage и service_settings — расход поставщика по заданиям, потолок общего ключа.

На бета-тесте прогоны людей без своего ключа идут на общем ключе службы, и
платит за них владелец. Две таблицы ради этого:

* `llm_usage` — строка на задание, звавшее модель: все входные токены,
  попадания в кэш, выход, доллары целыми микродолларами, модель и чей ключ
  платил (`own` / `shared`). Растёт приращением на каждый вызов модели,
  поэтому расход упавшего, отменённого и убитого по таймауту задания в ней
  есть. Ссылки на задание и проект — без внешних ключей: строки `jobs` уходят
  по сроку хранения и каскадом с проектом, а расход общего ключа не должен
  обнуляться удалением проекта (`runs/models.py`). Уходит строка только с
  человеком (`CASCADE`);
* `service_settings` — «ключ → JSON» для того, что владелец правит в админке;
  первым ключом — потолок общего ключа по умолчанию. Строки не заводятся:
  нет строки — потолок ноль, общий ключ никому без личного потолка не
  доступен.

Личный потолок колонки не требует: он ложится в `users.limits` ключом
`shared_usd_monthly`, рядом с `monthly_units` и `quota_bytes`.

Revision ID: e5c93a1f7b24
Revises: d41b8e2c7a90
Create Date: 2026-12-14
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'e5c93a1f7b24'
down_revision = 'd41b8e2c7a90'
branch_labels = None
depends_on = None

# Копии длин из `runs.models` и `ids`, а не импорт: миграция применяется той
# версией правил, при которой её написали.
ID_LEN = 36
SOURCE_MAX = 8
PROVIDER_MAX = 64
MODEL_MAX = 128
KIND_MAX = 32
SETTING_KEY_MAX = 64


def upgrade() -> None:
    op.create_table(
        'llm_usage',
        sa.Column('user_id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('job_id', sa.String(length=ID_LEN), nullable=True),
        sa.Column('project_id', sa.String(length=ID_LEN), nullable=True),
        sa.Column('job_kind', sa.String(length=KIND_MAX), nullable=False),
        sa.Column('period_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('provider', sa.String(length=PROVIDER_MAX), nullable=False),
        sa.Column('model', sa.String(length=MODEL_MAX), nullable=False),
        sa.Column('key_source', sa.String(length=SOURCE_MAX), nullable=False),
        sa.Column('calls', sa.Integer(), nullable=False),
        sa.Column('estimated_calls', sa.Integer(), nullable=False),
        sa.Column('input_tokens', sa.BigInteger(), nullable=False),
        sa.Column('cache_hit_tokens', sa.BigInteger(), nullable=False),
        sa.Column('cache_write_tokens', sa.BigInteger(), nullable=False),
        sa.Column('output_tokens', sa.BigInteger(), nullable=False),
        sa.Column('cost_micros', sa.BigInteger(), nullable=False),
        sa.Column('unpriced_calls', sa.Integer(), nullable=False),
        sa.Column('budget_stopped', sa.Boolean(), nullable=False),
        sa.Column('id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'],
                                name=op.f('fk_llm_usage_user_id_users'),
                                ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_llm_usage')),
    )
    with op.batch_alter_table('llm_usage', schema=None) as batch_op:
        batch_op.create_index('ux_llm_usage_job', ['job_id'], unique=True)
        batch_op.create_index('ix_llm_usage_user_period',
                              ['user_id', 'period_at'], unique=False)
        batch_op.create_index('ix_llm_usage_source_period',
                              ['key_source', 'period_at'], unique=False)

    op.create_table(
        'service_settings',
        sa.Column('key', sa.String(length=SETTING_KEY_MAX), nullable=False),
        sa.Column('value', sa.JSON(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_by', sa.String(length=ID_LEN), nullable=True),
        sa.ForeignKeyConstraint(['updated_by'], ['users.id'],
                                name=op.f('fk_service_settings_updated_by_users'),
                                ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('key', name=op.f('pk_service_settings')),
    )


def downgrade() -> None:
    op.drop_table('service_settings')
    with op.batch_alter_table('llm_usage', schema=None) as batch_op:
        batch_op.drop_index('ix_llm_usage_source_period')
        batch_op.drop_index('ix_llm_usage_user_period')
        batch_op.drop_index('ux_llm_usage_job')
    op.drop_table('llm_usage')
