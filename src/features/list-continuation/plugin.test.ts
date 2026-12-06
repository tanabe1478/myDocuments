import { describe, expect, it } from 'vitest';
import { createPluginRegistry } from '../../plugin-api';
import { LIST_CONTINUATION_SETTING_KEY, listContinuationPlugin } from '.';

const registry = () => createPluginRegistry([listContinuationPlugin]);
const ENV = { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false } as const;

describe('list continuation plugin registration', () => {
  it('declares itself for the current API as an editor-tier plugin', () => {
    expect(registry().records).toEqual([{ id: 'list-continuation', name: 'リストの継続', version: '1.0.0', status: 'active', reason: null }]);
  });

  it('registers the setting under the same key as before, as a string that is "tight" by default', () => {
    const [setting] = registry().settings;
    expect(setting).toMatchObject({ key: 'listContinuation', defaultValue: 'tight' });
    expect(LIST_CONTINUATION_SETTING_KEY).toBe('listContinuation');
  });

  it('reads the two valid values, and any other value (wrong case, other types, empty) as the default', () => {
    const [setting] = registry().settings;
    expect(setting?.normalize('tight')).toBe('tight');
    expect(setting?.normalize('preserve')).toBe('preserve');
    for (const bad of ['loose', '', 'Preserve', 'TIGHT', ' tight', 1, 0, true, false, null, undefined, ['preserve'], { value: 'preserve' }]) {
      expect(setting?.normalize(bad), String(bad)).toBe('tight');
    }
  });

  it('puts a radio item in the editing section, with the same legend, choices (values and labels), and hint as before', () => {
    expect(registry().settingsItems('editing.body')).toEqual([
      {
        pluginId: 'list-continuation',
        placement: 'editing.body',
        order: 100,
        kind: 'radio',
        settingKey: 'listContinuation',
        name: 'list-continuation',
        legend: 'リストの継続',
        options: [
          { value: 'tight', label: '空行を入れない' },
          { value: 'preserve', label: 'リストの形に合わせる' },
        ],
        hint: '空行で区切ったリストで Enter を押したとき、次の項目の前にも空行を入れるか',
      },
    ]);
    expect(registry().settingsItems('appearance.writingAids')).toEqual([]);
  });

  it('registers no command (no shortcut is taken)', () => {
    expect(registry().commands).toEqual([]);
  });

  it('does not depend on the document kind (the extension is not rebuilt when the kind changes)', () => {
    const [ext] = registry().editorExtensions;
    expect(ext).toMatchObject({ pluginId: 'list-continuation', settingKey: 'listContinuation', defaultValue: 'tight', dependsOnTextKind: false });
  });
});

describe('list continuation extension', () => {
  it('preserve: adds no extension, leaving Enter to lang-markdown', () => {
    expect(registry().editorExtensions[0]?.create('preserve', ENV)).toEqual([]);
  });

  it('is a valid extension for the host (the registry builds a state with it and keeps the plugin active)', () => {
    const r = registry();
    r.editorExtensions[0]?.create('tight', ENV);
    r.editorExtensions[0]?.create('preserve', ENV);
    expect(r.records[0]?.status).toBe('active');
  });
});
