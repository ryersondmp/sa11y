import { test, expect } from '@playwright/test';

// Translations
import Sa11yLangBg from '../src/lang/bg.js';
import Sa11yLangCs from '../src/lang/cs.js';
import Sa11yLangDa from '../src/lang/da.js';
import Sa11yLangDe from '../src/lang/de.js';
import Sa11yLangEl from '../src/lang/el.js';
import Sa11yLangEn from '../src/lang/en.js';
import Sa11yLangEnUS from '../src/lang/enUS.js';
import Sa11yLangEs from '../src/lang/es.js';
import Sa11yLangEt from '../src/lang/et.js';
import Sa11yLangFi from '../src/lang/fi.js';
import Sa11yLangFr from '../src/lang/fr.js';
import Sa11yLangHu from '../src/lang/hu.js';
import Sa11yLangId from '../src/lang/id.js';
import Sa11yLangIt from '../src/lang/it.js';
import Sa11yLangJa from '../src/lang/ja.js';
import Sa11yLangKo from '../src/lang/ko.js';
import Sa11yLangLt from '../src/lang/lt.js';
import Sa11yLangLv from '../src/lang/lv.js';
import Sa11yLangNb from '../src/lang/nb.js';
import Sa11yLangNl from '../src/lang/nl.js';
import Sa11yLangPl from '../src/lang/pl.js';
import Sa11yLangPtBR from '../src/lang/ptBR.js';
import Sa11yLangPtPT from '../src/lang/ptPT.js';
import Sa11yLangRo from '../src/lang/ro.js';
import Sa11yLangRu from '../src/lang/ru.js';
import Sa11yLangSk from '../src/lang/sk.js';
import Sa11yLangSl from '../src/lang/sl.js';
import Sa11yLangSv from '../src/lang/sv.js';
import Sa11yLangTa from '../src/lang/ta.js';
import Sa11yLangTr from '../src/lang/tr.js';
import Sa11yLangUk from '../src/lang/uk.js';
import Sa11yLangZh from '../src/lang/zh.js';

test.describe.configure({ mode: 'serial' });

/* i18n tests */
test.describe('Sa11y i18n tests', () => {
  test('Check language files.', async () => {
    const languages = [
      { lang: 'BG', obj: Sa11yLangBg },
      { lang: 'CS', obj: Sa11yLangCs },
      { lang: 'DA', obj: Sa11yLangDa },
      { lang: 'DE', obj: Sa11yLangDe },
      { lang: 'EL', obj: Sa11yLangEl },
      { lang: 'EN', obj: Sa11yLangEn },
      { lang: 'US', obj: Sa11yLangEnUS },
      { lang: 'ES', obj: Sa11yLangEs },
      { lang: 'ET', obj: Sa11yLangEt },
      { lang: 'FI', obj: Sa11yLangFi },
      { lang: 'FR', obj: Sa11yLangFr },
      { lang: 'HU', obj: Sa11yLangHu },
      { lang: 'ID', obj: Sa11yLangId },
      { lang: 'IT', obj: Sa11yLangIt },
      { lang: 'JA', obj: Sa11yLangJa },
      { lang: 'KO', obj: Sa11yLangKo },
      { lang: 'LT', obj: Sa11yLangLt },
      { lang: 'LV', obj: Sa11yLangLv },
      { lang: 'NB', obj: Sa11yLangNb },
      { lang: 'NL', obj: Sa11yLangNl },
      { lang: 'PL', obj: Sa11yLangPl },
      { lang: 'PTBR', obj: Sa11yLangPtBR },
      { lang: 'PTPT', obj: Sa11yLangPtPT },
      { lang: 'RO', obj: Sa11yLangRo },
      { lang: 'RU', obj: Sa11yLangRu },
      { lang: 'SK', obj: Sa11yLangSk },
      { lang: 'SL', obj: Sa11yLangSl },
      { lang: 'SV', obj: Sa11yLangSv },
      { lang: 'TA', obj: Sa11yLangTa },
      { lang: 'TR', obj: Sa11yLangTr },
      { lang: 'UK', obj: Sa11yLangUk },
      { lang: 'ZH', obj: Sa11yLangZh },
    ];

    function compareLanguageFilesWithEn(languageFiles) {
      const enKeys = Object.keys(Sa11yLangEn.strings);
      const issues = [];

      languageFiles.forEach(({ lang, obj }) => {
        const langKeys = Object.keys(obj.strings);
        const missingKeys = enKeys.filter((key) => !langKeys.includes(key));

        if (missingKeys.length > 0) {
          issues.push(`🚩 MISSING LANGUAGE KEYS IN ${lang}: ${missingKeys.join(', ')}`);
        }
      });

      // The custom message puts the missing keys in the failure report.
      expect(issues, issues.join('\n')).toHaveLength(0);
      console.info(`✅ All ${languageFiles.length} language files have ${enKeys.length} keys.`);
    }
    compareLanguageFilesWithEn(languages);
  });
});
