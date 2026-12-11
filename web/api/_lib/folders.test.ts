import { describe, expect, it } from 'vitest';
import { folderIdFromUrl, pickDateFolder, pickPlateFolder, plateFolderName } from './folders.js';

describe('carpetas de fotos (como Access)', () => {
  const plates = [
    { id: '1', name: 'CB125F-MKA37F' },
    { id: '2', name: 'TRANSALP 600V-KEL04' },
    { id: '3', name: 'NKD-KEL04X' },
  ];

  it('encuentra la carpeta que contiene la placa, sin importar mayúsculas ni guiones', () => {
    expect(pickPlateFolder(plates, 'mka37f')?.id).toBe('1');
    expect(pickPlateFolder(plates, 'KEL04')?.id).toBe('2'); // prefiere la que termina en la placa
    expect(pickPlateFolder(plates, 'ZZZ99Z')).toBeNull();
  });

  it('nombra las carpetas nuevas LÍNEA-PLACA', () => {
    expect(plateFolderName('cb 125f', 'mka37f')).toBe('CB 125F-MKA37F');
    expect(plateFolderName('a/b', 'X1')).toBe('A B-X1');
    expect(plateFolderName('', 'X1')).toBe('X1');
  });

  it('subcarpeta por fecha de ingreso, con un día de tolerancia', () => {
    const days = [
      { id: 'a', name: '2026-11-06' },
      { id: 'b', name: '2026-11-21 revisión' },
    ];
    expect(pickDateFolder(days, '2026-11-06')?.id).toBe('a');
    expect(pickDateFolder(days, '2026-11-07')?.id).toBe('a');
    expect(pickDateFolder(days, '2026-11-20')?.id).toBe('b');
    expect(pickDateFolder(days, '2026-11-10')).toBeNull();
    expect(pickDateFolder(days, '')).toBeNull();
  });

  it('lee el id de un enlace de carpeta', () => {
    expect(folderIdFromUrl('https://drive.google.com/drive/folders/1ZYbo_O7g5XgszDOkgsGXaMWpaGF_TJcM?usp=sharing')).toBe('1ZYbo_O7g5XgszDOkgsGXaMWpaGF_TJcM');
    expect(folderIdFromUrl('https://example.com')).toBeNull();
  });
});
