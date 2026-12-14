/**
 * StudioLaunch — короткие дороги в студию отчёта: адрес, кнопка «Открыть в
 * студии» и окно «Новый отчёт в студии».
 *
 * Новый отчёт заводится тем же запросом, что и в «Создать отчёт»
 * (`useCreateProjectReport`), только без бланка: служба сама даёт такому
 * документу тег тела `текст`, и студии есть куда писать. Работа нужна всегда
 * (отчёт живёт в ней вместе с материалами), поэтому окно спрашивает её — и
 * позволяет завести новую тут же, чтобы человек без единой работы попадал в
 * студию одним окном, а не тремя экранами.
 */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { useCurrentWorkspace } from '@/api/hooks'
import { useT } from '@/i18n'
import { Button, Dialog, Icon, Input, Select, useToast, type ButtonProps } from '@/ui'
import { canEditWorkspace, useCreateProject, useProjects } from '@/features/projects/data'

import { useCreateProjectReport } from './data'

/** Адрес студии отчёта. */
export function studioHref(projectId: string, runId: string): string {
  return `/reports/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}/studio`
}

/** Ссылка-кнопка «Открыть в студии». */
export function OpenInStudioButton({
  projectId,
  runId,
  name,
  size = 'sm',
  variant = 'secondary',
  iconOnly,
  className,
}: {
  projectId: string
  runId: string
  name?: string
  size?: ButtonProps['size']
  variant?: ButtonProps['variant']
  iconOnly?: boolean
  className?: string
}) {
  const t = useT()
  const label = name ? t('studioLaunch.openNamed', { name }) : t('studioLaunch.open')
  return (
    <Button
      variant={variant}
      size={size}
      iconOnly={iconOnly}
      className={className}
      aria-label={label}
      title={label}
      asChild
    >
      <Link to={studioHref(projectId, runId)}>
        <Icon name="cards" size={16} />
        {!iconOnly && t('studioLaunch.open')}
      </Link>
    </Button>
  )
}

const НОВАЯ = '__new__'

/** Окно «Новый отчёт в студии»: работа (или новая), имя — и сразу в студию. */
export function NewStudioReportDialog({
  open,
  onOpenChange,
  preferred,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Какую работу предложить первой. */
  preferred?: string
}) {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const workspace = useCurrentWorkspace()
  const projects = useProjects(open ? workspace.data?.id : undefined)
  const createProject = useCreateProject()
  const createReport = useCreateProjectReport()

  const [choice, setChoice] = useState('')
  const [projectName, setProjectName] = useState('')
  const [name, setName] = useState('')

  const список = projects.data ?? []
  // Своя, пока человек не выбрал; до того — предложенная, иначе последняя
  // заведённая, а без работ вовсе — «новая».
  const выбрана =
    choice === НОВАЯ || список.some((p) => p.id === choice)
      ? choice
      : preferred && список.some((p) => p.id === preferred)
        ? preferred
        : (список[список.length - 1]?.id ?? НОВАЯ)
  const canEdit = canEditWorkspace(workspace.data?.role)
  const busy = createProject.isPending || createReport.isPending

  const закрыть = (o: boolean) => {
    if (!o) {
      setChoice('')
      setProjectName('')
      setName('')
    }
    onOpenChange(o)
  }

  async function завести() {
    if (!workspace.data) return
    try {
      let projectId = выбрана
      if (выбрана === НОВАЯ) {
        const p = await createProject.mutateAsync({
          workspaceId: workspace.data.id,
          name: projectName.trim() || t('studioLaunch.projectNameDefault'),
          module: 'reports',
        })
        projectId = p.id
      }
      const отчёт = await createReport.mutateAsync({
        projectId,
        templateId: null,
        name: name.trim(),
      })
      закрыть(false)
      navigate(studioHref(projectId, отчёт.id))
    } catch (e) {
      toast.fail(e)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={закрыть}
      title={t('studioLaunch.new')}
      description={t('studioLaunch.newHint')}
      footer={
        <>
          <Button variant="ghost" onClick={() => закрыть(false)}>
            {t('common.action.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!canEdit || projects.isPending || !workspace.data}
            onClick={() => void завести()}
          >
            <Icon name="cards" size={16} />
            {t('studioLaunch.create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-s3">
        {!canEdit && workspace.data && (
          <p className="text-sm text-warn">{t('studioLaunch.noRights')}</p>
        )}
        <Select
          label={t('studioLaunch.projectLabel')}
          hint={t('studioLaunch.projectHint')}
          value={выбрана}
          disabled={projects.isPending}
          onChange={(e) => setChoice(e.target.value)}
        >
          {список.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={НОВАЯ}>{t('studioLaunch.newProject')}</option>
        </Select>
        {выбрана === НОВАЯ && (
          <Input
            label={t('studioLaunch.projectName')}
            value={projectName}
            placeholder={t('studioLaunch.projectNameDefault')}
            maxLength={200}
            onChange={(e) => setProjectName(e.target.value)}
          />
        )}
        <Input
          label={t('studioLaunch.nameLabel')}
          hint={t('studioLaunch.nameHint')}
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
    </Dialog>
  )
}
