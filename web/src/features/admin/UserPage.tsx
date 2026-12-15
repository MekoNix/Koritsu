/**
 * UserPage — карточка человека отдельной страницей: профиль, лимиты, расход,
 * сессии, ключи, работы, файлы и действия над аккаунтом.
 *
 * Ссылки — только от корня админки (`ADMIN_HOME`): область сидит на `*`, и
 * относительный адрес дописался бы к открытому.
 */
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { useT } from '@/i18n'
import { ADMIN_HOME } from '@/lib/adminApp'
import {
  Avatar,
  Button,
  Card,
  Chip,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  Input,
  Row,
  Select,
  SkeletonLines,
  Switch,
  useToast,
} from '@/ui'
import { formatBytes, formatDate, formatMoment, formatUnits } from '@/features/settings/format'

import {
  useAdminUser,
  useDeleteAdminUser,
  useDeleteUserFile,
  useRevokeUserSessions,
  useUserFiles,
  userFileUrl,
  userFilesArchiveUrl,
} from './api'
import { JobsPanel } from './JobsPanel'
import { userStatus } from './table'
import type { AdminFile, AdminUserDetail } from './types'
import { LlmSpendCard, UserDialog } from './UserDialog'
import { FRAME, NUM, TABLE, TD_COMPACT as TD, TH } from './tableStyles'

const BASE = ADMIN_HOME.replace(/\/$/, '')

const ТОН = { deleted: 'err', blocked: 'err', unconfirmed: 'warn', active: 'ok' } as const

const ВИДЫ = ['material', 'artifact', 'upload', 'template', 'avatar', 'internal'] as const

export function UserPage() {
  const t = useT()
  const { userId = '' } = useParams()
  const detail = useAdminUser(userId)

  if (detail.isLoading) return <SkeletonLines count={10} />
  if (detail.error)
    return (
      <div className="flex flex-col gap-s3">
        <Link
          to={`${BASE}/users`}
          className="inline-flex w-fit items-center gap-1 text-sm text-muted no-underline hover:text-ink"
        >
          <Icon name="arrowLeft" size={16} />
          {t('admin.userPage.back')}
        </Link>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </div>
    )
  if (!detail.data) return null
  return <UserView data={detail.data} onChanged={() => void detail.refetch()} key={userId} />
}

function UserView({ data, onChanged }: { data: AdminUserDetail; onChanged: () => void }) {
  const t = useT()
  const toast = useToast()
  const user = data.user
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const revoke = useRevokeUserSessions()
  const состояние = userStatus(user)
  const стёрт = data.erased

  async function выйти_везде() {
    try {
      const r = await revoke.mutateAsync(user.id)
      toast.success(t('admin.userPage.revoked', { n: r.revoked }))
      onChanged()
    } catch (e) {
      toast.fail(e)
    }
  }

  const активных = data.sessions.filter((с) => с.active).length

  return (
    <div className="flex flex-col gap-s4">
      <Link
        to={`${BASE}/users`}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted no-underline hover:text-ink"
      >
        <Icon name="arrowLeft" size={16} />
        {t('admin.userPage.back')}
      </Link>

      <Card>
        <div className="flex flex-wrap items-center gap-s3">
          <Avatar id={user.id} size={52} label={user.email} />
          <div className="min-w-0">
            <div className="break-all font-display text-lg font-semibold text-ink-strong">
              {user.nickname}
            </div>
            <div className="break-all text-sm text-muted">{user.email}</div>
            <div className="break-all font-mono text-xs text-muted">{user.id}</div>
          </div>
          <div className="flex flex-wrap gap-s2">
            {user.is_admin && <Chip tone="info">{t('admin.users.role.admin')}</Chip>}
            <Chip tone={ТОН[состояние]}>
              {стёрт ? t('admin.userPage.erased') : t(`admin.users.status.${состояние}`)}
            </Chip>
            <Chip>{user.plan}</Chip>
          </div>
          {!стёрт && (
            <div className="ml-auto flex flex-wrap gap-s2">
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                <Icon name="edit" size={16} />
                {t('admin.userPage.edit')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void выйти_везде()}
                loading={revoke.isPending}
                disabled={активных === 0}
              >
                <Icon name="logout" size={16} />
                {t('admin.userPage.revoke')}
              </Button>
              <Button variant="danger" size="sm" onClick={() => setDeleting(true)}>
                <Icon name="trash" size={16} />
                {t('admin.userPage.delete')}
              </Button>
            </div>
          )}
        </div>
        {стёрт && <p className="text-sm text-muted">{t('admin.userPage.erasedHint')}</p>}
      </Card>

      <div className="grid gap-s4 lg:grid-cols-2">
        <Card title={t('admin.userPage.profile')}>
          <div className="flex flex-col">
            <Row label={t('admin.card.plan')}>{user.plan}</Row>
            <Row label={t('admin.card.created')}>{formatDate(user.created_at)}</Row>
            <Row label={t('admin.userPage.emailConfirmed')}>
              {user.email_confirmed ? t('admin.userPage.yes') : t('admin.userPage.no')}
            </Row>
            {user.blocked_at && (
              <Row label={t('admin.card.blocked')}>{formatDate(user.blocked_at)}</Row>
            )}
            {user.deleted_at && (
              <Row label={t('admin.card.deleted')}>{formatDate(user.deleted_at)}</Row>
            )}
            <Row label={t('admin.card.spent')}>
              {formatUnits(user.spent_units)} {t('common.unit.units')}
            </Row>
            <Row label={t('admin.card.bytesUsed')}>
              {formatBytes(user.bytes_used)} / {formatBytes(user.quota_bytes)}
            </Row>
            <Row label={t('admin.card.limits')}>
              {Object.keys(user.limits ?? {}).length === 0 ? (
                <span className="text-muted">{t('admin.userPage.limitsDefault')}</span>
              ) : (
                <span className="font-mono text-xs">
                  {Object.entries(user.limits)
                    .map(([k, v]) => `${k}=${String(v)}`)
                    .join(', ')}
                </span>
              )}
            </Row>
          </div>
        </Card>
        <LlmSpendCard user={user} />
      </div>

      <Card title={t('admin.userPage.sessions', { active: активных, total: data.sessions.length })}>
        {data.sessions.length === 0 ? (
          <Empty />
        ) : (
          <Table
            head={[
              t('admin.userPage.col.lastSeen'),
              t('admin.userPage.col.ip'),
              t('admin.userPage.col.agent'),
              t('admin.userPage.col.state'),
            ]}
          >
            {data.sessions.map((с) => (
              <tr key={с.id}>
                <td className={`${TD} whitespace-nowrap`}>{formatMoment(с.last_seen_at)}</td>
                <td className={`${TD} font-mono text-xs`}>{с.ip || '—'}</td>
                <td className={`${TD} break-all text-xs text-muted`}>{с.user_agent || '—'}</td>
                <td className={TD}>
                  {с.active ? (
                    <Chip tone="ok">{t('admin.userPage.sessionActive')}</Chip>
                  ) : (
                    <Chip>
                      {с.revoked_at
                        ? t('admin.userPage.sessionRevoked')
                        : t('admin.userPage.sessionExpired')}
                    </Chip>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <div className="grid gap-s4 lg:grid-cols-2">
        <Card title={t('admin.userPage.tokens')}>
          {data.api_tokens.length === 0 ? (
            <Empty />
          ) : (
            <Table
              head={[
                t('admin.userPage.col.name'),
                t('admin.userPage.col.lastUsed'),
                t('admin.userPage.col.state'),
              ]}
            >
              {data.api_tokens.map((т) => (
                <tr key={т.id}>
                  <td className={TD}>
                    <span className="block text-ink-strong">{т.name}</span>
                    <span className="block font-mono text-xs text-muted">
                      {т.prefix}… · {т.scopes.join(', ')}
                    </span>
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>{formatMoment(т.last_used_at)}</td>
                  <td className={TD}>
                    {т.revoked_at ? (
                      <Chip>{t('admin.userPage.revokedChip')}</Chip>
                    ) : (
                      <Chip tone="ok">{t('admin.userPage.liveChip')}</Chip>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title={t('admin.userPage.keys')}>
          {data.model_keys.length === 0 ? (
            <Empty />
          ) : (
            <Table
              head={[
                t('admin.userPage.col.provider'),
                t('admin.userPage.col.model'),
                t('admin.userPage.col.state'),
              ]}
            >
              {data.model_keys.map((к) => (
                <tr key={к.id}>
                  <td className={TD}>
                    <span className="text-ink-strong">{к.provider}</span>
                    <span className="ml-s2 font-mono text-xs text-muted">…{к.last4}</span>
                  </td>
                  <td className={`${TD} break-all font-mono text-xs`}>{к.model || '—'}</td>
                  <td className={TD}>
                    {к.revoked_at ? (
                      <Chip>{t('admin.userPage.revokedChip')}</Chip>
                    ) : (
                      <Chip tone="ok">{t('admin.userPage.liveChip')}</Chip>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>

      <Card title={t('admin.userPage.works', { n: data.projects.length })}>
        {data.projects.length === 0 ? (
          <Empty />
        ) : (
          <Table
            head={[
              t('admin.userPage.col.name'),
              t('admin.userPage.col.module'),
              t('admin.userPage.col.workspace'),
              t('admin.userPage.col.size'),
              t('admin.userPage.col.updated'),
            ]}
          >
            {data.projects.map((p) => (
              <tr key={p.id}>
                <td className={TD}>
                  <span className="block text-ink-strong">{p.name}</span>
                  {p.deleted_at && <Chip tone="warn">{t('admin.userPage.inTrash')}</Chip>}
                </td>
                <td className={`${TD} font-mono text-xs`}>{p.module || '—'}</td>
                <td className={TD}>{p.workspace_name ?? '—'}</td>
                <td className={`${TD} whitespace-nowrap font-mono text-xs`}>
                  {formatBytes(p.bytes)}
                </td>
                <td className={`${TD} whitespace-nowrap`}>{formatMoment(p.updated_at)}</td>
              </tr>
            ))}
          </Table>
        )}
        <div className="flex flex-wrap gap-s2 text-xs text-muted">
          {data.workspaces.map((w) => (
            <Chip key={w.id} tone={w.owner ? 'accent' : 'muted'}>
              {w.name} · {w.owner ? t('admin.userPage.wsOwner', { n: w.members ?? 0 }) : w.role}
            </Chip>
          ))}
          {data.templates.length > 0 && (
            <span>{t('admin.userPage.templates', { n: data.templates.length })}</span>
          )}
        </div>
      </Card>

      <FilesCard userId={user.id} disabled={стёрт} />

      <JobsPanel userId={user.id} title={t('admin.userPage.jobs')} />

      <UserDialog
        user={editing ? user : null}
        onClose={() => {
          setEditing(false)
          onChanged()
        }}
      />
      <DeleteUserDialog data={data} open={deleting} onClose={() => setDeleting(false)} />
    </div>
  )
}

function Empty() {
  const t = useT()
  return <EmptyState compact icon="inbox" title={t('admin.userPage.none')} />
}

/** Таблица карточки. `right` — номера столбцов с числами: шапка встаёт над ними. */
function Table({
  head,
  right = [],
  children,
}: {
  head: string[]
  right?: readonly number[]
  children: ReactNode
}) {
  return (
    <div className={FRAME}>
      <table className={TABLE}>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={`${i}-${h}`} className={right.includes(i) ? `${TH} text-right` : TH}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** Группа строки в таблице файлов: работа + сборка или работа + вид. */
function группа(f: AdminFile): string {
  return `${f.project_id ?? ''}|${f.build ? `b:${f.build.job_id}` : `k:${f.kind}`}`
}

function сравнить_файлы(a: AdminFile, b: AdminFile): number {
  const работа = (a.project_name ?? '\uffff').localeCompare(b.project_name ?? '\uffff', 'ru')
  if (работа !== 0) return работа
  if (a.project_id !== b.project_id) return (a.project_id ?? '').localeCompare(b.project_id ?? '')
  // Сборки — впереди прочего и новые сверху.
  if (!!a.build !== !!b.build) return a.build ? -1 : 1
  if (a.build && b.build && a.build.job_id !== b.build.job_id)
    return (b.build.built_at ?? '').localeCompare(a.build.built_at ?? '')
  if (a.kind !== b.kind) return a.kind.localeCompare(b.kind)
  const роль = (f: AdminFile) => ['docx', 'pdf', 'preview'].indexOf(f.build?.role ?? '')
  return роль(a) - роль(b) || a.path.localeCompare(b.path)
}

function подпись_группы(
  t: (k: string, v?: Record<string, string | number>) => string,
  f: AdminFile,
) {
  if (!f.build) return t(`admin.files.kind.${f.kind}`)
  const отчёт =
    f.build.report_name ||
    (f.build.report_n ? t('admin.files.reportN', { n: f.build.report_n }) : '')
  const when = formatMoment(f.build.built_at)
  return отчёт
    ? t('admin.files.buildOf', { report: отчёт, when })
    : t('admin.files.build', { when })
}

/** Вид файла по-человечески: у артефакта — что внутри, а не «артефакт». */
function вид_файла(t: (k: string) => string, f: AdminFile): string {
  if (f.kind !== 'artifact') return t(`admin.files.kind.${f.kind}`)
  if (f.build?.role && ['docx', 'pdf', 'preview'].includes(f.build.role))
    return t(`admin.files.role.${f.build.role}`)
  if (f.content_type) return f.content_type.toUpperCase()
  return t('admin.files.kind.artifact')
}

function FilesCard({ userId, disabled }: { userId: string; disabled: boolean }) {
  const t = useT()
  const toast = useToast()
  const files = useUserFiles(userId)
  const remove = useDeleteUserFile()
  const [kind, setKind] = useState('')
  const [internal, setInternal] = useState(false)
  const [confirm, setConfirm] = useState<AdminFile | null>(null)

  // Работа → сборка (новые сверху) → прочее по виду: так собранные отчёты
  // читаются комплектом DOCX + PDF + превью, а не россыпью хэшей.
  const rows = useMemo(
    () =>
      (files.data?.files ?? [])
        .filter((f) => (kind ? f.kind === kind : internal || f.kind !== 'internal'))
        .sort(сравнить_файлы),
    [files.data, kind, internal],
  )

  async function удалить() {
    if (!confirm) return
    try {
      await remove.mutateAsync({ userId, path: confirm.path })
      toast.success(t('admin.files.deleted'))
      setConfirm(null)
    } catch (e) {
      toast.fail(e)
    }
  }

  return (
    <Card
      title={t('admin.files.title', {
        n: files.data?.files.length ?? 0,
        size: formatBytes(files.data?.total_bytes ?? 0),
      })}
      desc={t('admin.files.hint')}
      action={
        <Button asChild variant="secondary" size="sm">
          <a href={userFilesArchiveUrl(userId)} download>
            <Icon name="download" size={16} />
            {t('admin.files.zip')}
          </a>
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-s3">
        <Select
          aria-label={t('admin.files.kindFilter')}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className="w-[220px]"
        >
          <option value="">{t('admin.files.kindAll')}</option>
          {ВИДЫ.map((в) => (
            <option key={в} value={в}>
              {t(`admin.files.kind.${в}`)}
            </option>
          ))}
        </Select>
        {!kind && (
          <label className="flex cursor-pointer items-center gap-s2 text-sm text-ink">
            <Switch checked={internal} onChange={(e) => setInternal(e.target.checked)} />
            {t('admin.files.showInternal')}
          </label>
        )}
      </div>

      {files.isLoading ? (
        <SkeletonLines count={4} />
      ) : files.error ? (
        <ErrorState error={files.error} onRetry={() => void files.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon="folder" title={t('admin.files.empty')} />
      ) : (
        <Table
          head={[
            t('admin.files.col.file'),
            t('admin.files.col.kind'),
            t('admin.files.col.work'),
            t('admin.files.col.size'),
            t('admin.files.col.modified'),
            '',
          ]}
          right={[3]}
        >
          {rows.map((f, i) => (
            <Fragment key={f.path}>
              {группа(f) !== (i > 0 ? группа(rows[i - 1] as AdminFile) : null) && (
                <tr>
                  <td
                    colSpan={6}
                    className="border-b border-line bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink"
                  >
                    <Icon
                      name={f.build ? 'file' : 'folder'}
                      size={12}
                      className="mr-1 inline text-muted"
                    />
                    {f.project_name ?? t('admin.files.noProject')}
                    {' · '}
                    {подпись_группы(t, f)}
                  </td>
                </tr>
              )}
              <tr>
                <td className={TD}>
                  <span className="block break-all text-ink-strong">{f.label ?? f.name}</span>
                  <span className="block break-all font-mono text-[11px] text-muted">{f.path}</span>
                </td>
                <td className={TD}>
                  <Chip tone={f.kind === 'internal' ? 'muted' : 'info'}>{вид_файла(t, f)}</Chip>
                </td>
                <td className={TD}>{f.project_name ?? '—'}</td>
                <td className={`${TD} ${NUM} text-xs`}>{formatBytes(f.size)}</td>
                <td className={`${TD} whitespace-nowrap`}>{formatMoment(f.modified_at)}</td>
                <td className={`${TD} whitespace-nowrap text-right`}>
                  <Button asChild variant="ghost" size="sm" iconOnly>
                    <a
                      href={userFileUrl(userId, f.path)}
                      download
                      aria-label={t('admin.files.download')}
                      title={t('admin.files.download')}
                    >
                      <Icon name="download" size={16} />
                    </a>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    disabled={disabled}
                    aria-label={t('admin.files.delete')}
                    title={t('admin.files.delete')}
                    onClick={() => setConfirm(f)}
                    className="text-err"
                  >
                    <Icon name="trash" size={16} />
                  </Button>
                </td>
              </tr>
            </Fragment>
          ))}
        </Table>
      )}

      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t('admin.files.deleteTitle')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              {t('common.action.cancel')}
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => void удалить()}>
              {t('admin.files.delete')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink">
          {t('admin.files.deleteConfirm', { name: confirm?.label ?? confirm?.name ?? '' })}
        </p>
        <p className="mt-s2 break-all font-mono text-xs text-muted">{confirm?.path}</p>
        {confirm?.kind === 'internal' && (
          <p className="mt-s2 text-xs text-warn">{t('admin.files.internalWarn')}</p>
        )}
      </Dialog>
    </Card>
  )
}

function DeleteUserDialog({
  data,
  open,
  onClose,
}: {
  data: AdminUserDetail
  open: boolean
  onClose: () => void
}) {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const remove = useDeleteAdminUser()
  const [typed, setTyped] = useState('')
  const user = data.user
  const совпало = typed.trim().toLowerCase() === user.email.trim().toLowerCase()

  async function удалить() {
    try {
      await remove.mutateAsync({ userId: user.id, confirmEmail: typed.trim() })
      toast.success(t('admin.userPage.deleted'))
      onClose()
      navigate(`${BASE}/users`)
    } catch (e) {
      toast.fail(e)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setTyped('')
          onClose()
        }
      }}
      title={t('admin.userPage.deleteTitle')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.action.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={!совпало}
            loading={remove.isPending}
            onClick={() => void удалить()}
          >
            {t('admin.userPage.deleteForever')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-s3">
        <p className="text-sm text-ink">{t('admin.userPage.deleteText', { who: user.nickname })}</p>
        <ul className="list-disc pl-s4 text-sm text-ink">
          <li>{t('admin.userPage.deleteWorks', { n: data.projects.length })}</li>
          {data.others_projects_in_workspaces > 0 && (
            <li className="text-err">
              {t('admin.userPage.deleteOthers', { n: data.others_projects_in_workspaces })}
            </li>
          )}
          <li>{t('admin.userPage.deleteFiles', { size: formatBytes(user.bytes_used) })}</li>
          <li>{t('admin.userPage.deleteRest')}</li>
        </ul>
        <p className="text-xs text-muted">{t('admin.userPage.deleteKept')}</p>
        <Input
          label={t('admin.userPage.deleteType', { email: user.email })}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
        />
      </div>
    </Dialog>
  )
}
