/* Транслит песен: японский, немецкий, французский -> русские буквы.
   Всё считается в браузере, текст никуда не отправляется.
   Для японского лениво загружается словарь kuromoji (~17 МБ, один раз). */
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

    var mode = 'auto';          // auto | ja | de | fr
    var jaReady = false;
    var jaLoading = null;
    var kuroshiro = null;
    var runToken = 0;
    var timer = null;

    var LANG_NAME = { ja: 'японский', de: 'немецкий', fr: 'французский' };

    var SAMPLES = {
        ja: '君の名前を呼ぶよ\n夜明けまで歌おう\nこの声が届くように',
        de: 'Ich will mit dir tanzen\nUnd deine Hand halten\nDie ganze Nacht',
        fr: 'Je veux chanter avec toi\nToute la nuit\nEt danser encore'
    };
    var sampleOrder = ['ja', 'de', 'fr'];
    var sampleIdx = 0;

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
            setStatus('Не удалось определить язык — выберите немецкий или французский вручную.', 'warn');
            return;
        }

        if (lang === 'ja') {
            try {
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
                            : ' В тексте нет каны — возможно, это китайский: пока инструмент читает только японский.';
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
            } catch (err) {
                setStatus('Ошибка японского словаря: ' + err.message, 'error');
            }
            return;
        }

        if (lang === 'de') {
            output.textContent = translitGerman(text);
            setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
            return;
        }

        output.textContent = translitFrench(text);
        setStatus('Язык: ' + LANG_NAME[lang] + '. Это чтение по правилам, а не перевод.', 'ok');
    }

    function awaitJapanese() {
        if (jaReady) return Promise.resolve();
        if (jaLoading) return jaLoading;
        jaLoading = (function () {
            return loadScript('vendor/kuromoji/kuromoji.js')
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
        })();
        return jaLoading;
    }

    function loadScript(src) {
        return new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = src;
            s.onload = function () { resolve(); };
            s.onerror = function () { reject(new Error(src)); };
            document.head.appendChild(s);
        });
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
        est: 'э', es: 'е', et: 'е', suis: 'сюи', sommes: 'сом', êtes: 'эт', sont: 'сон',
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
        un: 'ён'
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
            .replace(/[’']/g, '')          // l'amour -> lamour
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

    function detectLang(text) {
        if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(text)) return 'ja';
        if (/[\u3400-\u9fff\uf900-\ufaff]/.test(text)) return 'ja';
        if (/[äöüß]/i.test(text)) return 'de';
        if (/[çœàâéèêëîïôùûÿ]/i.test(text)) return 'fr';

        var words = text.toLowerCase().match(/[a-zà-ÿœ]+/g) || [];
        var de = 0, fr = 0;
        words.forEach(function (w) {
            if (DE_WORDS.indexOf(w) >= 0) de++;
            if (FR_WORDS.indexOf(w) >= 0) fr++;
        });
        if (de > fr) return 'de';
        if (fr > de) return 'fr';
        return null;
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
            // в режиме «Авто» кнопка по кругу показывает примеры всех трёх языков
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
