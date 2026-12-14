/**
 * assets — ЗАГЛУШКА (владелец — часть C студии). Подписи по договору.
 */
import { BASE_PATH } from '@/lib/basePath'

export function assetUrl(projectId: string, src: string): string {
  const id = src.startsWith('asset:') ? src.slice('asset:'.length) : src
  return `${BASE_PATH}/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(id)}`
}

export async function uploadAsset(projectId: string, file: File): Promise<{ src: string }> {
  void projectId
  void file
  throw new Error('uploadAsset: not implemented')
}
