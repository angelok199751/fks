/* Транслит песен: японский, китайский, корейский, немецкий, французский,
   португальский и английский -> русские буквы.
   Всё считается в браузере, текст никуда не отправляется.
   Японский и китайский словари, а также словарь английских произношений
   загружаются лениво — только при первом тексте на этом языке. */
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var input = $('sourceText');
    var output = $('resultText');
    var statusEl = $('translitStatus');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.lang-tab'));
    var copyBtn = $('copyBtn');
    var sampleBtn = $('sampleBtn');
    var clearBtn = $('clearBtn');

    var mode = 'auto';          // auto | ja | zh | ko | de | fr | pt | en
    var runToken = 0;
    var timer = null;

    var jaReady = false;
    var jaLoading = null;
    var kuroshiro = null;

    var zhReady = false;
    var zhLoading = null;

    var enReady = false;
    var enLoading = null;
    var EN_DICT = null;

    var LANG_NAME = {
        ja: 'японский',
        zh: 'китайский',
        ko: 'корейский',
        de: 'немецкий',
        fr: 'французский',
        pt: 'португальский',
        en: 'английский'
    };

    var SAMPLES = {
        ja: '君の名前を呼ぶよ\n夜明けまで歌おう\nこの声が届くように',
        zh: '你好世界\n我们一起唱歌\n今夜不眠',
        ko: '사랑해\n너를 만나서\n행복해',
        de: 'Ich will mit dir tanzen\nUnd deine Hand halten\nDie ganze Nacht',
        fr: 'Je veux chanter avec toi\nToute la nuit\nEt danser encore',
        pt: 'Eu quero cantar com você\nA noite inteira\nAté o sol nascer',
        en: 'We can sing together\nUnder the summer sky\nTill the morning light'
    };
    var sampleOrder = ['ja', 'zh', 'ko', 'de', 'fr', 'pt', 'en'];
    var sampleIdx = 0;

    var CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

    /* ------------------------------------------------------------
       Статус и запуск
       ------------------------------------------------------------ */

    function setStatus(text, kind) {
        if (!statusEl) return;
        statusEl.textContent = text || '';
        statusEl.dataset.kind = kind || '';
    }

    function setActiveTab(lang) {
        tabs.forEach(function (b) {
            var on = b.dataset.lang === lang;
            b.classList.toggle('active', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
    }

    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(run, 220);
    }

    function runNow() {
        clearTimeout(timer);
        run();
    }

    function run() {
        var text = input.value;
        var token = ++runToken;

        if (!text.trim()) {
            output.textContent = '';
            setStatus('');
            return;
        }

        var hasKana = /[\u3040-\u30ff\u31f0-\u31ff]/.test(text);
        var lang = mode === 'auto' ? detectLang(text) : mode;

        if (!lang) {
            output.textContent = '';
            setStatus('Не удалось определить язык — выберите его в списке вручную.', 'warn');
            return;
        }

        if (lang === 'ja') {
            if (!jaReady) {
                output.textContent = '';
                setStatus('Загружаю словарь для кандзи (~17 МБ, один раз)…', 'loading');
            }
            awaitJapanese().then(function () {
                if (token !== runToken) return;
                return translitJapanese(text).then(function (result) {
                    if (token !== runToken) return;
                    output.textContent = result;
                    var unread = /[\u3040-\u30ff\u3400-\u9fff]/.test(result);
                    var extra = hasKana
                        ? ''
                        : ' В тексте нет каны — возможно, это китайский: выберите «Китайский» вручную.';
                    if (unread) extra += ' Часть иероглифов не распознана.';
                    setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение, а не перевод.' + extra,
                        (hasKana && !unread) ? 'ok' : 'warn');
                });
            }).catch(function (err) {
                if (token !== runToken) return;
                output.textContent = '';
                setStatus('Не удалось загрузить японский словарь. ' +
                    'Если страница открыта как файл, откройте её через сайт. ' +
                    (err && err.message ? '(' + err.message + ')' : ''), 'error');
            });
            return;
        }

        if (lang === 'zh') {
            if (!zhReady) {
                output.textContent = '';
                setStatus('Загружаю китайский словарь (~0,3 МБ, один раз)…', 'loading');
            }
            awaitChinese().then(function () {
                if (token !== runToken) return;
                var result = translitChinese(text);
                output.textContent = result;
                var unread = CJK_RE.test(result);
                setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение (пиньинь), а не перевод.' +
                    (unread ? ' Часть иероглифов не распознана.' : ''),
                    unread ? 'warn' : 'ok');
            }).catch(function (err) {
                if (token !== runToken) return;
                output.textContent = '';
                setStatus('Не удалось загрузить китайский словарь. ' +
                    'Откройте страницу через сайт. ' +
                    (err && err.message ? '(' + err.message + ')' : ''), 'error');
            });
            return;
        }

        if (lang === 'en') {
            if (!enReady) {
                output.textContent = '';
                setStatus('Загружаю словарь английских произношений (~3,3 МБ, один раз)…', 'loading');
            }
            awaitEnglish().then(function () {
                if (token !== runToken) return;
                output.textContent = translitEnglish(text);
                setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по словарю, а не перевод.', 'ok');
            }).catch(function (err) {
                if (token !== runToken) return;
                output.textContent = '';
                setStatus('Не удалось загрузить английский словарь. ' +
                    'Если страница открыта как файл, откройте её через сайт. ' +
                    (err && err.message ? '(' + err.message + ')' : ''), 'error');
            });
            return;
        }

        if (lang === 'ko') {
            output.textContent = translitKorean(text);
            setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
            return;
        }

        if (lang === 'de') {
            output.textContent = translitGerman(text);
            setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
            return;
        }

        if (lang === 'pt') {
            output.textContent = translitPortuguese(text);
            setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
            return;
        }

        output.textContent = translitFrench(text);
        setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
    }

    /* ------------------------------------------------------------
       Ленивая загрузка словарей
       ------------------------------------------------------------ */

    function loadScript(src) {
        return new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = src;
            s.onload = function () { resolve(); };
            s.onerror = function () { reject(new Error(src)); };
            document.head.appendChild(s);
        });
    }

    function awaitJapanese() {
        if (jaReady) return Promise.resolve();
        if (jaLoading) return jaLoading;
        jaLoading = loadScript('vendor/kuromoji/kuromoji.js')
            .then(function () { return loadScript('vendor/kuroshiro.min.js'); })
            .then(function () { return loadScript('vendor/kuroshiro-analyzer-kuromoji.min.js'); })
            .then(function () {
                if (typeof kuromoji === 'undefined' ||
                    typeof Kuroshiro === 'undefined' ||
                    typeof KuromojiAnalyzer === 'undefined') {
                    throw new Error('библиотеки не загрузились');
                }
                kuroshiro = new Kuroshiro();
                return kuroshiro.init(new KuromojiAnalyzer({
                    dictPath: 'vendor/kuromoji/dict/'
                }));
            })
            .then(function () { jaReady = true; })
            .catch(function (err) {
                jaLoading = null;   // следующая попытка загрузит заново
                throw err;
            });
        return jaLoading;
    }

    function awaitChinese() {
        if (zhReady) return Promise.resolve();
        if (zhLoading) return zhLoading;
        zhLoading = loadScript('vendor/pinyin-pro.min.js')
            .then(function () {
                if (typeof pinyinPro === 'undefined') {
                    throw new Error('pinyin-pro не загрузился');
                }
                zhReady = true;
            })
            .catch(function (err) {
                zhLoading = null;
                throw err;
            });
        return zhLoading;
    }

    function awaitEnglish() {
        if (enReady) return Promise.resolve();
        if (enLoading) return enLoading;
        enLoading = fetch('vendor/cmu/cmu-dict.txt')
            .then(function (response) {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.text();
            })
            .then(function (text) {
                var map = new Map();
                var lines = text.split('\n');
                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i];
                    if (!line) continue;
                    var tab = line.indexOf('\t');
                    if (tab > 0) {
                        map.set(line.slice(0, tab), line.slice(tab + 1));
                    }
                }
                EN_DICT = map;
                enReady = true;
            })
            .catch(function (err) {
                enLoading = null;
                throw err;
            });
        return enLoading;
    }

    /* ------------------------------------------------------------
       Японский: kuroshiro -> ромадзи -> кириллица
       ------------------------------------------------------------ */

    function translitJapanese(text) {
        var lines = text.split(/\r?\n/);
        var result = [];
        var chain = Promise.resolve();

        lines.forEach(function (line) {
            chain = chain.then(function () {
                if (!line.trim()) { result.push(''); return; }
                return kuroshiro.convert(line, {
                    to: 'romaji',
                    mode: 'spaced',
                    romajiSystem: 'hepburn'
                }).then(function (romaji) {
                    result.push(romajiToCyrillic(romaji));
                });
            });
        });

        return chain.then(function () { return result.join('\n'); });
    }

    var ROMAJI_3 = {
        kya: 'кя', kyu: 'кю', kyo: 'кё',
        gya: 'гя', gyu: 'гю', gyo: 'гё',
        sha: 'ся', shu: 'сю', sho: 'сё',
        cha: 'тя', chu: 'тю', cho: 'тё',
        nya: 'ня', nyu: 'ню', nyo: 'нё',
        hya: 'хя', hyu: 'хю', hyo: 'хё',
        bya: 'бя', byu: 'бю', byo: 'бё',
        pya: 'пя', pyu: 'пю', pyo: 'пё',
        mya: 'мя', myu: 'мю', myo: 'мё',
        rya: 'ря', ryu: 'рю', ryo: 'рё',
        shi: 'си', chi: 'ти', tsu: 'цу'
    };

    var ROMAJI_2 = {
        ka: 'ка', ki: 'ки', ku: 'ку', ke: 'кэ', ko: 'ко',
        ga: 'га', gi: 'ги', gu: 'гу', ge: 'гэ', go: 'го',
        sa: 'са', si: 'си', su: 'су', se: 'сэ', so: 'со',
        za: 'дза', zi: 'дзи', zu: 'дзу', ze: 'дзэ', zo: 'дзо',
        ta: 'та', ti: 'ти', tu: 'цу', te: 'тэ', to: 'то',
        da: 'да', di: 'ди', du: 'ду', de: 'дэ', do: 'до',
        na: 'на', ni: 'ни', nu: 'ну', ne: 'нэ', no: 'но',
        ha: 'ха', hi: 'хи', hu: 'фу', he: 'хэ', ho: 'хо',
        ba: 'ба', bi: 'би', bu: 'бу', be: 'бэ', bo: 'бо',
        pa: 'па', pi: 'пи', pu: 'пу', pe: 'пэ', po: 'по',
        ma: 'ма', mi: 'ми', mu: 'му', me: 'мэ', mo: 'мо',
        ya: 'я', yu: 'ю', yo: 'ё',
        ra: 'ра', ri: 'ри', ru: 'ру', re: 'рэ', ro: 'ро',
        wa: 'ва', wo: 'о', we: 'ве',
        ja: 'дзя', ju: 'дзю', jo: 'дзё', ji: 'дзи',
        fu: 'фу'
    };

    var ROMAJI_1 = {
        a: 'а', i: 'и', u: 'у', e: 'э', o: 'о',
        n: 'н', m: 'м', k: 'к', g: 'г', s: 'с', z: 'дз',
        t: 'т', d: 'д', h: 'х', b: 'б', p: 'п', r: 'р',
        y: 'й', w: 'в', f: 'ф', j: 'дж', c: 'к'
    };

    function romajiToCyrillic(text) {
        var norm = text.toLowerCase()
            .replace(/ā/g, 'aa').replace(/ī/g, 'ii').replace(/ū/g, 'uu')
            .replace(/ē/g, 'ee').replace(/ō/g, 'oo')
            .replace(/[’']/g, '')
            .replace(/ou/g, 'oo')          // arigatou -> arigato
            .replace(/([aeiou])\1+/g, '$1'); // долгие гласные не удваиваем

        return norm.replace(/[a-z]+/g, function (word) {
            var out = '';
            var i = 0;
            while (i < word.length) {
                var three = word.slice(i, i + 3);
                var two = word.slice(i, i + 2);
                if (ROMAJI_3[three]) { out += ROMAJI_3[three]; i += 3; continue; }
                if (ROMAJI_2[two]) { out += ROMAJI_2[two]; i += 2; continue; }

                var one = word.charAt(i);
                // n перед b/p/m читается как «м»: senpai -> сэмпай
                if (one === 'n' && /[bpm]/.test(word.charAt(i + 1))) {
                    out += 'м';
                    i++;
                    continue;
                }
                out += ROMAJI_1[one] || one;
                i++;
            }
            return out
                .replace(/аи/g, 'ай')
                .replace(/ои/g, 'ой')
                .replace(/уи/g, 'уй')
                .replace(/эи/g, 'эй');
        });
    }

    /* ------------------------------------------------------------
       Китайский: пиньинь -> кириллица (система Палладия)
       ------------------------------------------------------------ */

    var PINYIN_INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't',
        'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's'];

    var PINYIN_INITIAL_CYR = {
        b: 'б', p: 'п', m: 'м', f: 'ф', d: 'д', t: 'т', n: 'н', l: 'л',
        g: 'г', k: 'к', h: 'х', j: 'цз', q: 'ц', x: 'с', zh: 'чж',
        ch: 'ч', sh: 'ш', r: 'ж', z: 'цз', c: 'ц', s: 'с'
    };

    var PINYIN_FINALS = {
        a: 'а', o: 'о', e: 'э', ai: 'ай', ei: 'эй', ao: 'ао', ou: 'оу',
        an: 'ань', en: 'энь', ang: 'ан', eng: 'эн', ong: 'ун', er: 'эр',
        i: 'и', ia: 'я', ie: 'е', iao: 'яо', iu: 'ю', iou: 'ю',
        ian: 'янь', in: 'инь', iang: 'ян', ing: 'ин', iong: 'юн',
        u: 'у', ua: 'уа', uo: 'о', uai: 'уай', ui: 'уй', uei: 'уй',
        uan: 'уань', un: 'унь', uen: 'унь', uang: 'уан', ueng: 'ун',
        'ü': 'юй', 'üe': 'юэ', 'üan': 'юань', 'ün': 'юнь',
        v: 'юй', ve: 'юэ', van: 'юань', vn: 'юнь'
    };

    // Целые слоги, которые пишутся не по схеме «инициаль + финаль».
    var PINYIN_WHOLE = {
        yi: 'и', ya: 'я', ye: 'е', yao: 'яо', you: 'ю', yan: 'янь',
        yin: 'инь', yang: 'ян', ying: 'ин', yong: 'юн', yo: 'йо',
        yu: 'юй', yue: 'юэ', yuan: 'юань', yun: 'юнь',
        wu: 'у', wa: 'ва', wo: 'во', wai: 'вай', wei: 'вэй',
        wan: 'вань', wen: 'вэнь', wang: 'ван', weng: 'вэн',
        zhi: 'чжи', chi: 'чи', shi: 'ши', ri: 'жи',
        zi: 'цзы', ci: 'цы', si: 'сы',
        er: 'эр', 'ê': 'э'
    };

    function translitChinese(text) {
        return text
            .replace(/[\u3400-\u9fff\uf900-\ufaff]+/g, function (run) {
                var syllables = pinyinPro.pinyin(run, {
                    toneType: 'none',
                    type: 'array',
                    nonZh: 'removed'
                });

                var out = [];
                syllables.forEach(function (syl) {
                    syl = String(syl).toLowerCase();
                    if (/^[a-züê]+$/.test(syl)) {
                        out.push(pinyinSyllable(syl));
                    } else {
                        out.push(syl);
                    }
                });
                return out.join(' ');
            })
            .replace(/\s+([，。！？、；：,.!?;:])/g, '$1')
            .replace(/[ \t]{2,}/g, ' ');
    }

    function pinyinSyllable(syl) {
        if (PINYIN_WHOLE[syl]) return PINYIN_WHOLE[syl];

        var initial = '';
        for (var i = 0; i < PINYIN_INITIALS.length; i++) {
            if (syl.indexOf(PINYIN_INITIALS[i]) === 0) {
                initial = PINYIN_INITIALS[i];
                break;
            }
        }

        var final = syl.slice(initial.length);
        if (!final) return PINYIN_INITIAL_CYR[initial] || '';

        // после j/q/x буква u читается как ü: ju -> цзюй
        if (initial && 'jqx'.indexOf(initial) >= 0 && final.charAt(0) === 'u') {
            final = 'ü' + final.slice(1);
        }

        var finalCyr = PINYIN_FINALS[final];
        if (!finalCyr && final.charAt(0) === 'u') {
            finalCyr = PINYIN_FINALS['ü' + final.slice(1)];
        }
        if (!finalCyr) return (PINYIN_INITIAL_CYR[initial] || '') + final;

        return (PINYIN_INITIAL_CYR[initial] || '') + finalCyr;
    }

    /* ------------------------------------------------------------
       Корейский: хангыль -> кириллица
       ------------------------------------------------------------ */

    var KO_INITIAL = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ',
        'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

    var KO_MEDIAL = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ',
        'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ'];

    var KO_FINAL = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ',
        'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ',
        'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

    var KO_INITIAL_BASE = {
        'ㄱ': 'к', 'ㄲ': 'кк', 'ㄴ': 'н', 'ㄷ': 'т', 'ㄸ': 'тт',
        'ㄹ': 'р', 'ㅁ': 'м', 'ㅂ': 'п', 'ㅃ': 'пп', 'ㅅ': 'с',
        'ㅆ': 'сс', 'ㅇ': '', 'ㅈ': 'ч', 'ㅉ': 'чч', 'ㅊ': 'чх',
        'ㅋ': 'кх', 'ㅌ': 'тх', 'ㅍ': 'пх', 'ㅎ': 'х'
    };

    var KO_INITIAL_VOICED = {
        'ㄱ': 'г', 'ㄷ': 'д', 'ㅂ': 'б', 'ㅈ': 'дж'
    };

    var KO_MEDIAL_CYR = {
        'ㅏ': 'а', 'ㅐ': 'э', 'ㅑ': 'я', 'ㅒ': 'е', 'ㅓ': 'о',
        'ㅔ': 'е', 'ㅕ': 'ё', 'ㅖ': 'е', 'ㅗ': 'о', 'ㅘ': 'ва',
        'ㅙ': 'вэ', 'ㅚ': 'ве', 'ㅛ': 'ё', 'ㅜ': 'у', 'ㅝ': 'во',
        'ㅞ': 'ве', 'ㅟ': 'ви', 'ㅠ': 'ю', 'ㅡ': 'ы', 'ㅢ': 'ый', 'ㅣ': 'и'
    };

    var KO_FINAL_CYR = {
        '': '', 'ㄱ': 'к', 'ㄲ': 'к', 'ㄳ': 'кс', 'ㄴ': 'н',
        'ㄵ': 'н', 'ㄶ': 'н', 'ㄷ': 'т', 'ㄹ': 'ль', 'ㄺ': 'к',
        'ㄻ': 'м', 'ㄼ': 'ль', 'ㄽ': 'ль', 'ㄾ': 'ль', 'ㄿ': 'п',
        'ㅀ': 'ль', 'ㅁ': 'м', 'ㅂ': 'п', 'ㅄ': 'пс', 'ㅅ': 'т',
        'ㅆ': 'т', 'ㅇ': 'н', 'ㅈ': 'т', 'ㅊ': 'т', 'ㅋ': 'к',
        'ㅌ': 'т', 'ㅍ': 'п', 'ㅎ': 'т'
    };

    // Согласная, которая «переезжает» в следующий слог перед ㅇ.
    var KO_LIAISON = {
        'ㄱ': 'ㄱ', 'ㄲ': 'ㄲ', 'ㄳ': 'ㄱ', 'ㄴ': 'ㄴ', 'ㄵ': 'ㄴ',
        'ㄶ': 'ㄴ', 'ㄷ': 'ㄷ', 'ㄹ': 'ㄹ', 'ㄺ': 'ㄱ', 'ㄻ': 'ㅁ',
        'ㄼ': 'ㄹ', 'ㄽ': 'ㄹ', 'ㄾ': 'ㄹ', 'ㄿ': 'ㅂ', 'ㅀ': 'ㄹ',
        'ㅁ': 'ㅁ', 'ㅂ': 'ㅂ', 'ㅄ': 'ㅂ', 'ㅅ': 'ㅅ', 'ㅆ': 'ㅆ',
        'ㅇ': 'ㅇ', 'ㅈ': 'ㅈ', 'ㅊ': 'ㅊ', 'ㅋ': 'ㅋ', 'ㅌ': 'ㅌ',
        'ㅍ': 'ㅍ', 'ㅎ': 'ㅎ'
    };

    var KO_VOICING_FINAL = { 'ㄴ': 1, 'ㄹ': 1, 'ㅁ': 1, 'ㅇ': 1 };

    var KO_EXCEPTIONS = {
        '서울': 'сеул',
        '한국': 'хангук',
        '대한민국': 'тэханмингук',
        '김치': 'кимчхи',
        '안녕': 'аннён',
        '안녕하세요': 'аннёнхасеё',
        '감사합니다': 'камсахамнида',
        '사랑해': 'саранхэ',
        '좋아': 'чоа',
        '오빠': 'оппа',
        '언니': 'онни',
        '괜찮아': 'квенчана'
    };

    function translitKorean(text) {
        var chars = Array.from(text);
        var out = '';
        var prevVoiced = false;

        for (var idx = 0; idx < chars.length; idx++) {
            var ch = chars[idx];
            var code = ch.charCodeAt(0);

            if (code < 0xAC00 || code > 0xD7A3) {
                out += ch;
                if (/[\s.,!?;:()[\]{}\-—–"'«»]/.test(ch)) prevVoiced = false;
                continue;
            }

            var syllable = code - 0xAC00;
            var initial = KO_INITIAL[Math.floor(syllable / 588)];
            var medial = KO_MEDIAL[Math.floor((syllable % 588) / 28)];
            var final = KO_FINAL[syllable % 28];

            // исключения для частых слов
            var start = idx;
            var end = idx + 1;
            while (end < chars.length) {
                var c2 = chars[end].charCodeAt(0);
                if (c2 < 0xAC00 || c2 > 0xD7A3) break;
                end++;
            }
            var word = chars.slice(start, end).join('');
            if (KO_EXCEPTIONS[word]) {
                out += KO_EXCEPTIONS[word];
                idx = end - 1;
                prevVoiced = false;
                continue;
            }

            var next = (idx + 1 < chars.length) ? chars[idx + 1].charCodeAt(0) : 0;
            var nextIsHangul = next >= 0xAC00 && next <= 0xD7A3;
            var nextInitial = '';
            if (nextIsHangul) {
                var nextSyl = next - 0xAC00;
                nextInitial = KO_INITIAL[Math.floor(nextSyl / 588)];
            }

            // перенос конечной согласной в следующий слог перед ㅇ
            if (final && nextIsHangul && nextInitial === 'ㅇ') {
                var moved = KO_LIAISON[final];
                out += koSyllable(initial, medial, '', prevVoiced);
                // следующий слог начнётся с перенесённой согласной
                var nextSyl2 = next - 0xAC00;
                var nextMedial = KO_MEDIAL[Math.floor((nextSyl2 % 588) / 28)];
                var nextFinal = KO_FINAL[nextSyl2 % 28];
                out += koSyllable(moved, nextMedial, nextFinal, true);
                idx++; // следующий слог уже обработан
                prevVoiced = true;
                continue;
            }

            out += koSyllable(initial, medial, final, prevVoiced);
            prevVoiced = !final || !!KO_VOICING_FINAL[final];
        }

        return out;
    }

    function koSyllable(initial, medial, final, voiced) {
        var iniCyr;
        if (voiced && KO_INITIAL_VOICED[initial]) {
            iniCyr = KO_INITIAL_VOICED[initial];
        } else {
            iniCyr = KO_INITIAL_BASE[initial] || '';
        }
        var medCyr = KO_MEDIAL_CYR[medial] || '';
        var finCyr = KO_FINAL_CYR[final] || '';
        return iniCyr + medCyr + finCyr;
    }

    /* ------------------------------------------------------------
       Немецкий
       ------------------------------------------------------------ */

    var DE_VOWELS = 'aeiouäöü';
    var DE_MULTI = [
        ['tsch', 'ч'], ['dsch', 'дж'], ['sch', 'ш'],
        ['tion', 'цион'], ['chs', 'кс'], ['ch', 'х'], ['ck', 'к'],
        ['ph', 'ф'], ['th', 'т'], ['qu', 'кв'], ['tz', 'ц'], ['dt', 'т'], ['ss', 'с'],
        ['äu', 'ой'], ['eu', 'ой'], ['ei', 'ай'], ['ai', 'ай'],
        ['ie', 'и'], ['au', 'ау'], ['aa', 'а'], ['ee', 'е'], ['oo', 'о']
    ];
    var DE_START = [['sp', 'шп'], ['st', 'шт'], ['ja', 'я'], ['ju', 'ю'], ['je', 'е']];
    var DE_SINGLE = {
        a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х',
        i: 'и', j: 'й', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п',
        q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'ф', w: 'в', x: 'кс',
        y: 'ю', z: 'ц', ä: 'э', ö: 'ё', ü: 'ю', ß: 'с'
    };
    var DE_EXCEPTIONS = {
        rammstein: 'рамштайн',
        'rammsteins': 'рамштайнс'
    };

    function translitGerman(text) {
        return text.replace(/[A-Za-zÄÖÜäöüßẞ]+/g, function (word) {
            return deWord(word);
        });
    }

    function deWord(word) {
        var lower = word.toLowerCase();
        if (DE_EXCEPTIONS[lower]) return capitalize(DE_EXCEPTIONS[lower], word);

        var out = '';
        var i = 0;
        while (i < lower.length) {
            if (i === 0) {
                var start = DE_START.filter(function (p) { return lower.indexOf(p[0]) === 0; })[0];
                if (start && lower.length > start[0].length) {
                    out += start[1];
                    i += start[0].length;
                    continue;
                }
            }

            if (lower.slice(i) === 'ig') { out += 'их'; i += 2; continue; }

            var found = null;
            for (var k = 0; k < DE_MULTI.length; k++) {
                if (lower.substr(i, DE_MULTI[k][0].length) === DE_MULTI[k][0]) {
                    found = DE_MULTI[k];
                    break;
                }
            }
            if (found) { out += found[1]; i += found[0].length; continue; }

            var ch = lower.charAt(i);
            var prev = lower.charAt(i - 1);
            var next = lower.charAt(i + 1);

            if (ch === 's') {
                if (DE_VOWELS.indexOf(next) >= 0 && (i === 0 || DE_VOWELS.indexOf(prev) >= 0)) {
                    out += 'з';
                } else {
                    out += 'с';
                }
            } else if (ch === 'h') {
                if (prev && DE_VOWELS.indexOf(prev) >= 0) {
                    // после гласной h не читается: sehen -> зеен
                } else {
                    out += 'х';
                }
            } else if (ch === 'c') {
                out += (next && 'eiyäöü'.indexOf(next) >= 0) ? 'ц' : 'к';
            } else if (ch === 'l') {
                if (next === 'l' && i + 2 === lower.length) {
                    out += 'ль';
                    i += 2;
                    continue;
                }
                out += (next && DE_VOWELS.indexOf(next) >= 0) ? 'л' : 'ль';
            } else if (ch === 'e' && i === 0) {
                out += 'э';
            } else if (ch === 'e' && next === 'r' && i + 2 === lower.length && lower.length <= 4) {
                out += 'э';   // der, er, wer -> дэр, эр, вэр; Mutter -> муттер
            } else {
                out += DE_SINGLE[ch] || ch;
            }
            i++;
        }

        // оглушение в конце слова: Tag -> так, und -> унт
        var devoice = { 'б': 'п', 'д': 'т', 'г': 'к', 'з': 'с', 'в': 'ф' };
        var last = out.slice(-1);
        if (devoice[last]) out = out.slice(0, -1) + devoice[last];

        return capitalize(out, word);
    }

    /* ------------------------------------------------------------
       Французский
       ------------------------------------------------------------ */

    var FR_VOWELS = 'aàâeéèêëiîïoôuùûüyÿœ';
    var FR_EXCEPTIONS = {
        e: 'е',
        le: 'лё', les: 'ле', ce: 'сё', ces: 'се', je: 'жё',
        me: 'мё', mes: 'ме', te: 'тё', tes: 'те', se: 'сё', ses: 'се',
        ne: 'нё', de: 'дё', des: 'де', que: 'кё', qui: 'ки', quoi: 'куа',
        est: 'э', es: 'е', et: 'э', suis: 'сюи', sommes: 'сом', êtes: 'эт', sont: 'сон',
        femme: 'фам', homme: 'ом', monsieur: 'мёсьё', madame: 'мадам',
        aujourd: 'ожурд', hui: 'юи',
        comment: 'коман', content: 'контан', moment: 'моман', souvent: 'суван',
        argent: 'аржан', different: 'диферан', 'différent': 'диферан',
        'différente': 'диферант', client: 'клиан', 'présent': 'презан',
        absent: 'абсан', violent: 'виолан', accident: 'аксидан',
        excellent: 'эксэлан', urgent: 'юржан', prudent: 'продан',
        'récent': 'ресан', apparent: 'апаран', 'évident': 'эвидан', orient: 'орьян',
        ville: 'виль', mille: 'миль', tranquille: 'транкиль',
        pied: 'пье', nez: 'не', sept: 'сэт', huit: 'юит', clef: 'кле', fils: 'фис',
        un: 'ён', 'œil': 'ёй', yeux: 'йё', longtemps: 'лонтан', 'plaît': 'плэ', plait: 'плэ'
    };
    var FR_ELISION = {
        c: 'с', n: 'н', j: 'ж', l: 'л', d: 'д', m: 'м', s: 'с', t: 'т', qu: 'к'
    };
    var FR_ER_KEEP = {
        hiver: 1, hier: 1, fier: 1, mer: 1, cher: 1, fer: 1, enfer: 1, amer: 1,
        super: 1, poster: 1, cancer: 1, laser: 1, ether: 1
    };
    var FR_SINGLE = {
        a: 'а', à: 'а', â: 'а', b: 'б', c: 'к', d: 'д',
        e: 'е', é: 'е', è: 'э', ê: 'э', ë: 'э',
        f: 'ф', g: 'г', h: '', i: 'и', î: 'и', ï: 'и',
        j: 'ж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', ô: 'о',
        p: 'п', q: 'к', r: 'р', t: 'т', u: 'ю', ù: 'ю', û: 'ю', ü: 'ю',
        v: 'в', w: 'в', x: 'кс', y: 'и', ÿ: 'и', z: 'з', œ: 'ё', ç: 'с'
    };

    // Длинные сочетания проверяются раньше коротких.
    var FR_PAIRS = [
        ['euill', 'ёй'], ['ueill', 'ёй'], ['eill', 'ей'], ['aill', 'ай'],
        ['eaux', 'о'], ['eau', 'о'],
        ['oeu', 'ё'], ['œux', 'ё'], ['eux', 'ё'], ['œu', 'ё'], ['eu', 'ё'],
        ['ieux', 'ьё'], ['ieu', 'ьё'], ['ien', 'ьен'],
        ['oin', 'уэн'], ['ou', 'у'], ['oi', 'уа'], ['oy', 'уай'],
        ['au', 'о'],
        ['euil', 'ёй'], ['ueil', 'ёй'], ['ail', 'ай'], ['eil', 'ей'],
        ['tion', 'сьон'], ['sion', 'сьон'],
        ['ai', 'э'], ['ei', 'э'], ['ay', 'эй'], ['ey', 'эй'],
        ['ch', 'ш'], ['ph', 'ф'], ['gn', 'нь'], ['qu', 'к'], ['th', 'т'],
        ['ss', 'с'], ['tt', 'т'], ['mm', 'м'], ['nn', 'н'], ['pp', 'п'],
        ['bb', 'б'], ['dd', 'д'], ['ff', 'ф'], ['ll', 'л'], ['rr', 'р']
    ];

    function translitFrench(text) {
        return text
            // элизия: c'est -> сest, l'amour -> лamour, j'aime -> жaime
            .replace(/(^|[^A-Za-zÀ-ÿŒœ])(qu|c|n|j|l|d|m|s|t)['’]/gi, function (m, pre, p) {
                var cyr = FR_ELISION[p.toLowerCase()] || p;
                if (p.charAt(0) === p.charAt(0).toUpperCase()) {
                    cyr = cyr.charAt(0).toUpperCase() + cyr.slice(1);
                }
                return pre + cyr;
            })
            .replace(/[’']/g, '')          // остальные апострофы просто убираем
            .replace(/[A-Za-zÀ-ÖØ-öø-ÿŒœ]+/g, function (word) {
                return frWord(word);
            });
    }

    function frWord(word) {
        var lower = word.toLowerCase();
        if (FR_EXCEPTIONS[lower]) return capitalize(FR_EXCEPTIONS[lower], word);

        var suffix = '';
        var w = lower;
        var endedInE = false;
        var hasSuffix = false;

        // глагольные окончания и немые звуки
        if (w.length > 5 && /aient$/.test(w)) { w = w.slice(0, -5); suffix = 'э'; hasSuffix = true; }
        else if (w.length > 4 && /(ais|ait)$/.test(w)) { w = w.slice(0, -3); suffix = 'э'; hasSuffix = true; }
        else if (w.length > 4 && /ent$/.test(w)) {
            w = w.slice(0, -3);
            hasSuffix = true;
            if (/m$/.test(w)) suffix = 'ан';   // -ment читается «ман»
        }
        else if (w.length > 4 && /er$/.test(w) && !FR_ER_KEEP[w]) { w = w.slice(0, -2); suffix = 'е'; hasSuffix = true; }
        else if (w.length > 3 && /(ez|et)$/.test(w)) { w = w.slice(0, -2); suffix = 'е'; hasSuffix = true; }
        else if (w.length > 2 && /e$/.test(w)) { endedInE = true; }

        // конечные немые согласные: temps -> tan, grand -> gran, nuit -> nui
        var guard = 0;
        while (!endedInE && !hasSuffix && /[tsdxzgp]$/.test(w) && w.length > 1 && guard++ < 3) {
            w = w.slice(0, -1);
        }

        var out = frBody(w, !hasSuffix) + suffix;
        return capitalize(out, word);
    }

    function frBody(w, allowFinalSoft) {
        var out = '';
        var i = 0;
        while (i < w.length) {
            var rest = w.slice(i);
            var ch = w.charAt(i);
            var next = w.charAt(i + 1);

            // конечная немая e: aime -> эм, rose -> роз
            if (ch === 'e' && i === w.length - 1) { i++; continue; }

            // ll на конце после гласной: elle -> эль
            if (allowFinalSoft && rest.slice(0, 2) === 'll' && i + 2 === w.length) {
                out += 'ль';
                i += 2;
                continue;
            }

            // ill: fille -> фий, famille -> фамий, travail -> травай (через ail)
            if (rest.indexOf('ill') === 0) {
                var prev = w.charAt(i - 1);
                out += isFrVowel(prev) ? 'й' : 'ий';
                i += 3;
                continue;
            }
            if (rest.indexOf('il') === 0 && i + 2 === w.length) {
                out += 'иль';
                i += 2;
                continue;
            }

            // конечная l после гласной: il -> иль, seul -> сёль
            if (allowFinalSoft && ch === 'l' && i === w.length - 1 && isFrVowel(w.charAt(i - 1))) {
                out += 'ль';
                i++;
                continue;
            }

            // l перед немой конечной e: table -> табль, étoile -> етуаль
            if (allowFinalSoft && ch === 'l' && next === 'e' && i + 2 === w.length) {
                out += 'ль';
                i += 2;
                continue;
            }

            // носовые гласные; удвоенная согласная после гласной — не носовая: comme, donne
            var nasal = null;
            if (/^(an|am|en|em)$/.test(rest.slice(0, 2))) nasal = 'ан';
            else if (/^(on|om)$/.test(rest.slice(0, 2))) nasal = 'он';
            else if (/^(in|im|yn|ym)$/.test(rest.slice(0, 2))) nasal = 'эн';
            else if (/^(un|um)$/.test(rest.slice(0, 2))) nasal = 'ён';

            // g + u перед гласной: guerre -> гер, guider -> гиде
            if (ch === 'g' && next === 'u' && isFrVowel(w.charAt(i + 2))) {
                out += 'г';
                i += 2;
                continue;
            }

            if (nasal && w.charAt(i + 2) !== rest.charAt(1) && !isFrVowel(w.charAt(i + 2))) {
                out += nasal;
                i += 2;
                continue;
            }

            var used = null;
            for (var k = 0; k < FR_PAIRS.length; k++) {
                if (w.substr(i, FR_PAIRS[k][0].length) === FR_PAIRS[k][0]) {
                    used = FR_PAIRS[k];
                    break;
                }
            }
            if (used) { out += used[1]; i += used[0].length; continue; }

            if (ch === 's') {
                var p = w.charAt(i - 1);
                out += (isFrVowel(p) && isFrVowel(next)) ? 'з' : 'с';
            } else if (ch === 'c') {
                out += (next && 'eiy'.indexOf(next) >= 0) ? 'с' : 'к';
            } else if (ch === 'g') {
                out += (next && 'eiy'.indexOf(next) >= 0) ? 'ж' : 'г';
            } else {
                out += FR_SINGLE[ch] !== undefined ? FR_SINGLE[ch] : ch;
            }
            i++;
        }
        return out;
    }

    function isFrVowel(ch) {
        return !!ch && FR_VOWELS.indexOf(ch) >= 0;
    }

    /* ------------------------------------------------------------
       Португальский (бразильское чтение)
       ------------------------------------------------------------ */

    var PT_VOWELS = 'aáâãàeéêëiíoóôõuúüy';
    var PT_EXCEPTIONS = {
        e: 'и', o: 'у', a: 'а', os: 'ус', as: 'ас',
        eu: 'эу', tu: 'ту', você: 'восе', vocês: 'восес',
        'não': 'нау', sim: 'син', amor: 'амор', saudade: 'саудаджи',
        'coração': 'корасау', 'são': 'сан', paulo: 'паулу', brasil: 'бразил',
        rio: 'риу', obrigado: 'обригаду', obrigada: 'обригада',
        deus: 'деус', jesus: 'жезус', noite: 'нойчи', dia: 'джиа',
        tem: 'тен', 'têm': 'тен', bem: 'бен', bom: 'бон', boa: 'боа',
        luz: 'лус', paz: 'пас', voz: 'вос', feliz: 'фелис', sol: 'соу',
        que: 'ки', de: 'джи', te: 'чи', me: 'ми', se: 'си', lhe: 'льи',
        um: 'ун', uma: 'ума', 'nós': 'нос', 'vós': 'вос'
    };
    var PT_SINGLE = {
        a: 'а', 'á': 'а', 'â': 'а', 'ã': 'ан', 'à': 'а',
        b: 'б', c: 'к', d: 'д', e: 'е', 'é': 'э', 'ê': 'е',
        f: 'ф', g: 'г', h: '', i: 'и', 'í': 'и', j: 'ж', k: 'к',
        l: 'л', m: 'м', n: 'н', o: 'о', 'ó': 'о', 'ô': 'о', 'õ': 'он',
        p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', 'ú': 'у',
        'ü': 'у', v: 'в', w: 'в', x: 'ш', y: 'и', z: 'з', 'ç': 'с'
    };

    function translitPortuguese(text) {
        return text.replace(/[A-Za-zÀ-ÖØ-öø-ÿÃãÕõÇç]+/g, function (word) {
            return ptWord(word);
        });
    }

    function ptWord(word) {
        var lower = word.toLowerCase();
        if (PT_EXCEPTIONS[lower]) return capitalize(PT_EXCEPTIONS[lower], word);

        var w = lower;

        // бразильское произношение конечных гласных: noite -> noiti, mundo -> mundu
        if (w.length > 1 && /e$/.test(w)) w = w.slice(0, -1) + 'i';
        if (w.length > 1 && /o$/.test(w)) w = w.slice(0, -1) + 'u';
        if (/m$/.test(w)) w = w.slice(0, -1) + 'n';

        return capitalize(ptBody(w), word);
    }

    function ptBody(w) {
        var out = '';
        var i = 0;
        while (i < w.length) {
            var rest = w.slice(i);
            var ch = w.charAt(i);
            var next = w.charAt(i + 1);

            if (rest.indexOf('ão') === 0) { out += 'ау'; i += 2; continue; }
            if (rest.indexOf('ãe') === 0) { out += 'ай'; i += 2; continue; }
            if (rest.indexOf('õe') === 0) { out += 'ой'; i += 2; continue; }

            if (rest.indexOf('ch') === 0) { out += 'ш'; i += 2; continue; }
            if (rest.indexOf('lh') === 0) { out += 'л'; i += 2; continue; }
            if (rest.indexOf('nh') === 0) { out += 'нь'; i += 2; continue; }
            if (rest.indexOf('rr') === 0) { out += 'р'; i += 2; continue; }
            if (rest.indexOf('ss') === 0) { out += 'с'; i += 2; continue; }
            if (rest.indexOf('sc') === 0 && 'ei'.indexOf(w.charAt(i + 2)) >= 0) {
                out += 'с';
                i += 2;
                continue;
            }
            if (rest.indexOf('qu') === 0) { out += 'к'; i += 2; continue; }
            if (rest.indexOf('gu') === 0 && 'ei'.indexOf(w.charAt(i + 2)) >= 0) {
                out += 'г';
                i += 2;
                continue;
            }

            if (rest.indexOf('ou') === 0) { out += 'оу'; i += 2; continue; }
            if (rest.indexOf('ei') === 0) { out += 'эй'; i += 2; continue; }
            if (rest.indexOf('ai') === 0) { out += 'ай'; i += 2; continue; }
            if (rest.indexOf('oi') === 0) { out += 'ой'; i += 2; continue; }
            if (rest.indexOf('ui') === 0) { out += 'уй'; i += 2; continue; }
            if (rest.indexOf('eu') === 0) { out += 'эу'; i += 2; continue; }
            if (rest.indexOf('iu') === 0) { out += 'ю'; i += 2; continue; }

            // бразильская палатализация: noite -> нойчи, dia -> джиа
            if (ch === 't' && next === 'i') { out += 'чи'; i += 2; continue; }
            if (ch === 'd' && next === 'i') { out += 'джи'; i += 2; continue; }

            if (ch === 'c') {
                out += (next && 'ei'.indexOf(next) >= 0) ? 'с' : 'к';
                i++;
                continue;
            }
            if (ch === 'g') {
                out += (next && 'ei'.indexOf(next) >= 0) ? 'ж' : 'г';
                i++;
                continue;
            }
            if (ch === 's') {
                var prev = w.charAt(i - 1);
                out += (PT_VOWELS.indexOf(prev) >= 0 && next && PT_VOWELS.indexOf(next) >= 0)
                    ? 'з' : 'с';
                i++;
                continue;
            }
            if (ch === 'z') {
                out += (i === w.length - 1) ? 'с' : 'з';
                i++;
                continue;
            }

            out += PT_SINGLE[ch] !== undefined ? PT_SINGLE[ch] : ch;
            i++;
        }
        return out;
    }

    /* ------------------------------------------------------------
       Английский: словарь CMU + правила для незнакомых слов
       ------------------------------------------------------------ */

    var ARP_VOWELS = {
        AA: 'а', AE: 'э', AH: 'а', AO: 'о', AW: 'ау', AY: 'ай',
        EH: 'э', ER: 'эр', EY: 'эй', IH: 'и', IY: 'и', OW: 'оу',
        OY: 'ой', UH: 'у', UW: 'у'
    };
    var ARP_CONSONANTS = {
        B: 'б', CH: 'ч', D: 'д', DH: 'з', F: 'ф', G: 'г', HH: 'х',
        JH: 'дж', K: 'к', L: 'л', M: 'м', N: 'н', NG: 'нг', P: 'п',
        R: 'р', S: 'с', SH: 'ш', T: 'т', TH: 'с', V: 'в', W: 'в',
        Y: 'й', Z: 'з', ZH: 'ж'
    };

    // Частые песенные слова, где словарь даёт слишком «машинное» чтение.
    var EN_EXCEPTIONS = {
        hello: 'хэллоу',
        beautiful: 'бьютифул',
        music: 'мьюзик',
        together: 'тугезер',
        always: 'олуэйз',
        forever: 'форевер',
        goodbye: 'гудбай',
        of: 'ов'
    };

    function translitEnglish(text) {
        return text.replace(/[A-Za-z]+(?:['’][A-Za-z]+)*/g, function (word) {
            var lower = word.toLowerCase().replace(/’/g, "'");
            if (EN_EXCEPTIONS[lower]) return capitalize(EN_EXCEPTIONS[lower], word);
            var phones = EN_DICT && (
                EN_DICT.get(lower) ||
                EN_DICT.get(lower.replace(/'/g, '')) ||
                EN_DICT.get(lower.replace(/s'$/, 's'))
            );
            if (phones) return capitalize(arpabetToCyrillic(phones), word);
            return capitalize(englishFallback(lower), word);
        });
    }

    function arpabetToCyrillic(phones) {
        var parts = phones.match(/[A-Z]+[0-2]?/g) || [];
        var chunks = [];

        for (var p = 0; p < parts.length; p++) {
            var m = parts[p].match(/^([A-Z]+)([0-2])?$/);
            if (!m) continue;
            var base = m[1];
            var stress = m[2] === undefined ? null : Number(m[2]);

            if (ARP_VOWELS[base]) {
                var vowel = ARP_VOWELS[base];
                if (base === 'AH') vowel = stress === 0 ? 'э' : 'а';
                if (base === 'OW') {
                    // go -> гоу, но don't -> донт, rolling -> ролин
                    var next = p + 1 < parts.length ? parts[p + 1].match(/^([A-Z]+)/) : null;
                    var nextIsVowel = next && ARP_VOWELS[next[1]];
                    vowel = (p === parts.length - 1 || nextIsVowel) ? 'оу' : 'о';
                }
                chunks.push(vowel);
            } else if (ARP_CONSONANTS[base]) {
                chunks.push(ARP_CONSONANTS[base]);
            }
        }

        // й + гласная -> я/е/ю/ё
        var out = '';
        for (var i = 0; i < chunks.length; i++) {
            var chunk = chunks[i];
            if (chunk === 'й' && i + 1 < chunks.length) {
                var merged = { 'а': 'я', 'э': 'е', 'у': 'ю', 'о': 'ё', 'и': 'и' }[chunks[i + 1]];
                if (merged) {
                    out += merged;
                    i++;
                    continue;
                }
            }
            out += chunk;
        }
        return out;
    }

    var EN_RULES = [
        ['tion', 'шн'], ['sion', 'жн'], ['ture', 'чер'],
        ['ough', 'о'], ['augh', 'о'], ['eigh', 'эй'], ['igh', 'ай'],
        ['air', 'эр'], ['ear', 'ир'], ['eer', 'ир'],
        ['oo', 'у'], ['ee', 'и'], ['ea', 'и'], ['ie', 'и'],
        ['oa', 'оу'], ['ou', 'ау'], ['ow', 'оу'], ['oi', 'ой'],
        ['oy', 'ой'], ['au', 'о'], ['aw', 'о'],
        ['ai', 'эй'], ['ay', 'эй'], ['ei', 'эй'], ['ey', 'эй'],
        ['ue', 'у'], ['ew', 'ю'],
        ['ch', 'ч'], ['sh', 'ш'], ['ph', 'ф'], ['th', 'с'],
        ['wh', 'в'], ['ck', 'к'], ['qu', 'кв'], ['ng', 'нг'],
        ['kn', 'н'], ['wr', 'р'],
        ['ar', 'ар'], ['er', 'эр'], ['ir', 'эр'], ['ur', 'эр'],
        ['or', 'ор'], ['al', 'ол']
    ];

    var EN_SINGLE = {
        a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г',
        h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н',
        o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у',
        v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з'
    };

    function isEnVowel(ch) {
        return !!ch && 'aeiouy'.indexOf(ch) >= 0;
    }

    function englishFallback(word) {
        var w = word.replace(/[’']/g, '');
        var out = '';
        var i = 0;

        while (i < w.length) {
            var rest = w.slice(i);
            var used = null;
            for (var k = 0; k < EN_RULES.length; k++) {
                if (rest.indexOf(EN_RULES[k][0]) === 0) {
                    used = EN_RULES[k];
                    break;
                }
            }
            if (used) {
                out += used[1];
                i += used[0].length;
                continue;
            }

            var ch = w.charAt(i);
            var next = w.charAt(i + 1);

            if (ch === 'e' && i === w.length - 1) { i++; continue; }

            if (ch === 'c') {
                out += (next && 'eiy'.indexOf(next) >= 0) ? 'с' : 'к';
            } else if (ch === 'g') {
                out += (next && 'eiy'.indexOf(next) >= 0) ? 'дж' : 'г';
            } else if (ch === 's') {
                var prev = w.charAt(i - 1);
                out += (isEnVowel(prev) && isEnVowel(next)) ? 'з' : 'с';
            } else if (ch === 'y' && i === w.length - 1) {
                out += 'и';
            } else {
                out += EN_SINGLE[ch] || ch;
            }
            i++;
        }
        return out;
    }

    /* ------------------------------------------------------------
       Определение языка
       ------------------------------------------------------------ */

    var DE_WORDS = ['der', 'die', 'das', 'und', 'ich', 'du', 'wir', 'ihr', 'sie', 'es',
        'nicht', 'ist', 'sind', 'bin', 'bist', 'mit', 'auf', 'für', 'von', 'zu',
        'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'sich',
        'auch', 'aber', 'wie', 'was', 'wer', 'wo', 'wann', 'warum', 'mein',
        'dein', 'sein', 'unser', 'euer', 'liebe', 'herz', 'nacht', 'traum',
        'welt', 'zeit', 'leben', 'tanzen', 'singen', 'halten', 'will', 'kann',
        'muss', 'soll', 'darf', 'habe', 'hast', 'hat', 'haben', 'war', 'waren',
        'wird', 'werden', 'dich', 'mich', 'uns', 'euch', 'immer', 'wieder'];

    var FR_WORDS = ['le', 'la', 'les', 'un', 'une', 'des', 'et', 'je', 'tu', 'il',
        'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'est', 'suis', 'es',
        'sommes', 'êtes', 'sont', 'que', 'qui', 'quoi', 'dans', 'pour',
        'avec', 'pas', 'sur', 'sous', 'au', 'aux', 'ce', 'cet', 'cette',
        'ces', 'mon', 'ton', 'son', 'notre', 'votre', 'leur', 'leurs',
        'me', 'te', 'se', 'ne', 'de', 'du', 'en', 'plus', 'moins', 'très',
        'tout', 'tous', 'toute', 'toutes', 'amour', 'coeur', 'cœur', 'nuit',
        'jour', 'vie', 'monde', 'chanter', 'danser', 'aimer', 'veux', 'veut',
        'peux', 'peut', 'fais', 'fait', 'être', 'avoir', 'mais', 'ou', 'où',
        'quand', 'comment', 'pourquoi', 'comme', 'encore', 'toujours'];

    var PT_WORDS = ['o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das',
        'em', 'no', 'na', 'por', 'para', 'com', 'que', 'se', 'me', 'te', 'nos',
        'eu', 'tu', 'ele', 'ela', 'nós', 'vos', 'eles', 'elas', 'você', 'vocês',
        'é', 'sou', 'somos', 'são', 'era', 'foi', 'ser', 'ter', 'tem', 'têm',
        'amor', 'saudade', 'coração', 'vida', 'noite', 'dia', 'mundo', 'meu',
        'minha', 'seu', 'sua', 'tudo', 'sempre', 'quando', 'porque', 'mas',
        'mais', 'muito', 'bem', 'sim', 'dançar', 'cantar', 'beijo', 'sol',
        'mar', 'flor', 'luz', 'paz', 'deus', 'obrigado', 'obrigada',
        'quero', 'quer', 'cantar', 'dançar', 'você', 'voce', 'nao', 'coracao'];

    var EN_WORDS = ['the', 'and', 'you', 'your', 'i', 'me', 'my', 'we', 'our', 'us',
        'he', 'she', 'it', 'they', 'them', 'this', 'that', 'these', 'those',
        'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
        'have', 'has', 'had', 'will', 'would', 'can', 'could', 'should',
        'love', 'heart', 'night', 'day', 'world', 'life', 'baby', 'girl', 'boy',
        'dance', 'sing', 'dream', 'fire', 'rain', 'forever', 'goodbye', 'hello',
        'yeah', 'oh', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from',
        'not', 'no', 'yes', 'all', 'just', 'like', 'when', 'where', 'why',
        'how', 'what', 'who', 'because', 'so', 'but', 'if', 'then', 'there',
        'here', 'feel', 'feeling', 'time', 'song', 'music', 'stay', 'go',
        'come', 'take', 'make', 'know', 'want', 'need'];

    function detectLang(text) {
        if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(text)) return 'ja';
        if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return 'ko';
        if (CJK_RE.test(text)) return 'zh';

        var words = text.toLowerCase().match(/[a-zà-ÿœãõç]+/g) || [];
        var scores = { de: 0, fr: 0, pt: 0, en: 0 };

        words.forEach(function (w) {
            if (DE_WORDS.indexOf(w) >= 0) scores.de++;
            if (FR_WORDS.indexOf(w) >= 0) scores.fr++;
            if (PT_WORDS.indexOf(w) >= 0) scores.pt++;
            if (EN_WORDS.indexOf(w) >= 0) scores.en++;
        });

        var best = 'en';
        var bestScore = 0;
        ['de', 'fr', 'pt', 'en'].forEach(function (lang) {
            if (scores[lang] > bestScore) {
                best = lang;
                bestScore = scores[lang];
            }
        });

        // Словарные слова важнее диакритики: «você» — португальское,
        // хотя буква ê есть и во французском.
        if (bestScore >= 2) return best;

        if (/[ãõ]/i.test(text)) return 'pt';
        if (/[äöüß]/i.test(text)) return 'de';
        if (/[çœàâéèêëîïôùûÿ]/i.test(text)) return 'fr';

        return bestScore > 0 ? best : 'en';
    }

    /* ------------------------------------------------------------
       Интерфейс
       ------------------------------------------------------------ */

    function capitalize(value, original) {
        if (!value) return value;
        if (/^[A-ZÀ-ÞÄÖÜŒ]/.test(original)) {
            return value.charAt(0).toUpperCase() + value.slice(1);
        }
        return value;
    }

    tabs.forEach(function (btn) {
        btn.addEventListener('click', function () {
            mode = btn.dataset.lang;
            setActiveTab(mode);
            if (btn.scrollIntoView) {
                btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            runNow();
        });
    });

    input.addEventListener('input', schedule);

    clearBtn.addEventListener('click', function () {
        input.value = '';
        output.textContent = '';
        setStatus('');
        input.focus();
    });

    sampleBtn.addEventListener('click', function () {
        var lang;
        if (mode === 'auto') {
            // в режиме «Авто» кнопка по кругу показывает примеры всех языков
            lang = sampleOrder[sampleIdx % sampleOrder.length];
            sampleIdx++;
            setActiveTab('auto');
        } else {
            lang = mode;
        }
        input.value = SAMPLES[lang];
        runNow();
    });

    copyBtn.addEventListener('click', function () {
        var text = output.textContent;
        if (!text) { setStatus('Пока нечего копировать.', 'warn'); return; }
        var done = function () {
            var old = copyBtn.textContent;
            copyBtn.textContent = 'Скопировано';
            setTimeout(function () { copyBtn.textContent = old; }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
        } else {
            fallbackCopy(text, done);
        }
    });

    function fallbackCopy(text, done) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
        document.body.removeChild(ta);
    }

    run();
})();
