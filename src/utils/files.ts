import path from 'node:path';

export type FileKind = 'pdf' | 'docx' | 'png' | 'jpg';

export const ALLOWED_EXTENSIONS: Record<string, { kind: FileKind; mime: string[] }> = {
  pdf: { kind: 'pdf', mime: ['application/pdf'] },
  docx: { kind: 'docx', mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'] },
  png: { kind: 'png', mime: ['image/png'] },
  jpg: { kind: 'jpg', mime: ['image/jpeg'] },
  jpeg: { kind: 'jpg', mime: ['image/jpeg'] },
};

export function extOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

/** Убирает путь и управляющие символы из имени файла, присланного пользователем. */
export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim();
  return (clean || 'file').slice(0, 120);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}
