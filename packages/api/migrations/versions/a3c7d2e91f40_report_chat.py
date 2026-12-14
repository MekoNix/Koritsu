"""report_chat_messages — разговор с агентом об отчёте (студия отчёта).

Строка на реплику: человек или агент, текст, выбранный блок, задание `agent`,
которым агент отвечал, его итог и решения человека о предложенных правками.
Разговор свой у каждого человека и отчёта; уходит каскадом с проектом, отчётом
и человеком. На `jobs` ссылки нет: задания уходят по сроку хранения, а
разговор остаётся (`api/chat/models.py`).

Revision ID: a3c7d2e91f40
Revises: e5c93a1f7b24
Create Date: 2026-12-14
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'a3c7d2e91f40'
down_revision = 'e5c93a1f7b24'
branch_labels = None
depends_on = None

ID_LEN = 36
ROLE_MAX = 16
STATUS_MAX = 16


def upgrade() -> None:
    op.create_table(
        'report_chat_messages',
        sa.Column('project_id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('report_id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('user_id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('role', sa.String(length=ROLE_MAX), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('focus', sa.JSON(), nullable=True),
        sa.Column('job_id', sa.String(length=ID_LEN), nullable=True),
        sa.Column('status', sa.String(length=STATUS_MAX), nullable=False),
        sa.Column('result', sa.JSON(), nullable=True),
        sa.Column('error', sa.JSON(), nullable=True),
        sa.Column('decisions', sa.JSON(), nullable=True),
        sa.Column('id', sa.String(length=ID_LEN), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['project_id'], ['projects.id'],
                                name=op.f('fk_report_chat_messages_project_id_projects'),
                                ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['report_id'], ['project_runs.id'],
                                name=op.f('fk_report_chat_messages_report_id_project_runs'),
                                ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'],
                                name=op.f('fk_report_chat_messages_user_id_users'),
                                ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_report_chat_messages')),
    )
    with op.batch_alter_table('report_chat_messages', schema=None) as batch_op:
        batch_op.create_index('ix_report_chat_thread',
                              ['report_id', 'user_id', 'created_at'],
                              unique=False)
        batch_op.create_index('ix_report_chat_project', ['project_id'],
                              unique=False)


def downgrade() -> None:
    with op.batch_alter_table('report_chat_messages', schema=None) as batch_op:
        batch_op.drop_index('ix_report_chat_project')
        batch_op.drop_index('ix_report_chat_thread')
    op.drop_table('report_chat_messages')
