import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FileService } from '../src/services/FileService';
import { JPG_MIN, makePdf, PNG_1x1 } from './helpers';

const svc = new FileService('/tmp/sw-files-test', 1024 * 1024);

const docx = (withWord = true) =>
  Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      ...(withWord ? { 'word/document.xml': strToU8('<w:document/>') } : {}),
      'docProps/app.xml': strToU8('<Properties><Pages>3</Pages></Properties>'),
    }),
  );

describe('FileService', () => {
  it('принимает PDF, PNG, JPG, DOCX', async () => {
    expect(svc.validateContent('a.pdf', await makePdf()).kind).toBe('pdf');
    expect(svc.validateContent('a.png', PNG_1x1).kind).toBe('png');
    expect(svc.validateContent('a.jpeg', JPG_MIN).ext).toBe('jpg');
    expect(svc.validateContent('a.docx', docx()).kind).toBe('docx');
  });

  it('отклоняет неподдерживаемые форматы', () => {
    expect(() => svc.precheck('virus.exe', 'application/octet-stream', 10)).toThrow(/Неподдерживаемый/);
    expect(() => svc.precheck('notes.txt', 'text/plain', 10)).toThrow(/Неподдерживаемый/);
    expect(() => svc.precheck('x.pdf', 'image/png', 10)).toThrow(/не совпадает/);
  });

  it('отклоняет файл с подменённым расширением (проверка по содержимому)', () => {
    expect(() => svc.validateContent('fake.pdf', Buffer.from('MZ\x90\x00 not a pdf'))).toThrow(/не соответствует/);
    expect(() => svc.validateContent('fake.png', Buffer.from('%PDF-1.4 ...'))).toThrow(/не соответствует/);
  });

  it('отклоняет ZIP, замаскированный под DOCX', () => {
    expect(() => svc.validateContent('x.docx', docx(false))).toThrow(/DOCX/);
  });

  it('проверяет размер и пустые файлы', () => {
    expect(() => svc.precheck('a.pdf', 'application/pdf', 2 * 1024 * 1024)).toThrow(/слишком большой/);
    expect(() => svc.validateContent('a.pdf', Buffer.alloc(0))).toThrow(/пустой/);
    expect(() => svc.validateContent('a.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(2 * 1024 * 1024)]))).toThrow(/слишком большой/);
  });

  it('определяет количество страниц', async () => {
    expect(await svc.detectPages('pdf', await makePdf({ pages: 4 }))).toBe(4);
    expect(await svc.detectPages('docx', docx())).toBe(3);
    expect(await svc.detectPages('png', PNG_1x1)).toBe(1);
    expect(await svc.detectPages('pdf', Buffer.from('%PDF-1.4 broken'))).toBeNull();
  });

  it('защищает от path traversal', () => {
    expect(() => svc.resolve('../../etc/passwd')).toThrow(/путь/i);
    expect(svc.resolve('orders/1/a.pdf')).toContain('/tmp/sw-files-test/orders/1/a.pdf');
  });
});
