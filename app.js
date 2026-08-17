/* ======================================================
 * 消費税法 理論暗記アプリ
 * - 問題形式：理論（条文の題 → 内容を記述する文章題）1種類のみ
 * - 出題条件：カテゴリ／スコア条件（+3,+5,+7以下 など）
 * - 「すべてから出題」は完全無条件（全問題＋重み＋forcedQueue）
 * - 解答は自動採点：正答との文字一致率（LCSベース）で
 *     80%以上 → 〇 / 60〜80% → △ / それ未満 → ×
 * - 重みづけ出題・スコア記録は cloud-memo（旧アプリ）から踏襲
 * ====================================================== */
(() => {
  /* ===== LocalStorage Keys ===== */
  const LS_KEYS = {
    PROBLEMS: 'theory_problems_v1',
    APPSTATE: 'theory_app_state_v1',
    DAILYSTATS: 'theory_daily_stats_v1',
    CATEGORY_STATS: 'theory_category_stats_v1',
  };

  /* ===== 便利関数 ===== */
  const loadJSON = (k, fb) => {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : fb;
    } catch {
      return fb;
    }
  };
  const saveJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v));

  const uuid = () =>
    'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);

  const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };

  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  const parseCategories = (s) =>
    s
      ? String(s)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
      : [];

  const summaryFromText = (text) => {
    const t = String(text || '').replace(/\s+/g, '');
    if (!t) return '(空)';
    return t.slice(0, 24);
  };

  const escapeHTML = (str) =>
    String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const nl2br = (str) => escapeHTML(str || '').replace(/\n/g, '<br>');

  const normalizeProblem = (p) => {
    p.type = 'theory';
    if (typeof p.score !== 'number') p.score = 0;
    if (typeof p.answerCount !== 'number') p.answerCount = 0;
    if (typeof p.correctCount !== 'number') p.correctCount = 0;
    if (!Array.isArray(p.categories)) {
      p.categories = p.categories ? [].concat(p.categories) : [];
    }
    if (!p.title) p.title = '';
    if (!p.content) p.content = '';
    if (!p.summary) p.summary = summaryFromText(p.title);
    return p;
  };

  /* ===== 文字一致率（LCSベース） =====
   * 2 * LCS長 / (Aの文字数 + Bの文字数) を百分率で返す。
   * 空白・改行に加えて、（法35の２①②）のような法令番号や☆（重要度の星）は
   * 採点対象外として比較前に除去する。 */
  const CITATION_RE = /[（(][法令規則][^）)]*[）)]/g;
  const STAR_RE = /☆+/g;
  const normalizeForCompare = (s) =>
    String(s || '')
      .replace(CITATION_RE, '')
      .replace(STAR_RE, '')
      .replace(/\s+/g, '');

  function lcsLength(a, b) {
    const n = a.length;
    const m = b.length;
    if (!n || !m) return 0;
    let prev = new Array(m + 1).fill(0);
    let curr = new Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        if (a[i - 1] === b[j - 1]) curr[j] = prev[j - 1] + 1;
        else curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[m];
  }

  function similarityPercent(userText, correctText) {
    const a = normalizeForCompare(userText);
    const b = normalizeForCompare(correctText);
    if (!a.length || !b.length) return 0;
    const lcs = lcsLength(a, b);
    return (2 * lcs * 100) / (a.length + b.length);
  }

  /* ===== 大タイトル／小タイトルの抽出 =====
   * 内容の中で
   *   「１．」「２．」のように数字＋句点で始まる行 … 大タイトル（出題時に問題欄へ表示）
   *   「（１）」「（２）」のように数字を丸かっこで囲む行 … 小タイトル（解答欄にあらかじめ表示）
   * として扱う。どちらも採点（一致率の計算）の対象からは除外する。
   *
   * 小タイトルの行に、見出しではなく内容そのもの（次のマーカーまで他の行が
   * 続かない＝自己完結した項目）が書かれている場合は、マーカー部分だけを
   * 小タイトルとして残し、続きの文章は採点対象の内容行として分離する。
   * これは「次の行が別のマーカー（または末尾）かどうか」で判定するため、
   * 短い箇条書き（例:「（１）郵便切手類」）でも長い一文でも同じように扱える。 */
  const BIG_LABEL_RE = /^[0-9０-９]+[．.]/;
  const SMALL_LABEL_RE = /^[（(]\s*[0-9０-９]{1,2}\s*[）)]/;

  function analyzeLines(rawLines) {
    const isBig = (l) => BIG_LABEL_RE.test(l);
    const isSmall = (l) => SMALL_LABEL_RE.test(l);

    const bigLines = [];
    const skeletonLines = [];
    const answerLines = [];

    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i];

      if (isBig(line)) {
        bigLines.push(line);
        skeletonLines.push(line);
        i++;
        continue;
      }

      const m = line.match(SMALL_LABEL_RE);
      if (m) {
        const marker = m[0];
        const rest = line.slice(marker.length).trim();
        const next = rawLines[i + 1];
        const nextIsBoundary = !next || isBig(next) || isSmall(next);

        if (rest && nextIsBoundary) {
          // このマーカーの後に別の項目が続かない＝内容そのものがここに書かれている
          skeletonLines.push(marker);
          answerLines.push(rest);
        } else {
          // 見出しのみ。内容は後続の行に別途続く
          skeletonLines.push(line);
        }
        i++;
        continue;
      }

      answerLines.push(line);
      i++;
    }

    return { bigLines, skeletonLines, answerLines };
  }

  function splitContentLines(content) {
    const lines = String(content || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return analyzeLines(lines);
  }

  function stripLabelLines(text) {
    const lines = String(text || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return analyzeLines(lines).answerLines.join('\n');
  }

  function markFromPercent(percent) {
    if (percent >= 80) return 'o';
    if (percent >= 60) return 'd';
    return 'x';
  }

  /* ===== 状態 ===== */
  let problems = loadJSON(LS_KEYS.PROBLEMS, []).map(normalizeProblem);
  let appState = loadJSON(LS_KEYS.APPSTATE, {
    recentQueue: [],
    forcedQueue: [],
  });
  let dailyStats = loadJSON(LS_KEYS.DAILYSTATS, {});
  let categoryStats = loadJSON(LS_KEYS.CATEGORY_STATS, {});

  /* ===== シードデータ自動読み込み（初回起動時） =====
   * index.html 内の <div id="theoryBank" hidden> ... </div> に直接書かれた
   * HTML（<article class="theory-item" data-qid="..."> ... </article>）から
   * 問題を読み込む。JSONファイルではなくHTMLとして問題を保存・追記できるようにするため。 */
  function readSeedListFromDOM() {
    const bank = document.getElementById('theoryBank');
    if (!bank) return [];
    return Array.from(bank.querySelectorAll('.theory-item')).map((el) => {
      const qid = el.getAttribute('data-qid') || '';
      const qEl = el.querySelector('.theory-q');
      const title = (qEl ? qEl.textContent : '').trim();
      const content = Array.from(el.querySelectorAll('.theory-a p'))
        .map((p) => p.textContent.trim())
        .filter(Boolean)
        .join('\n');
      const categories = (el.getAttribute('data-categories') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return { k: qid, t: title, c: content, g: categories, a: title };
    });
  }

  const seedList = readSeedListFromDOM();

  function problemFromSeed(entry) {
    const now = Date.now();
    return normalizeProblem({
      id: uuid(),
      seedKey: entry.k,
      article: entry.a || '',
      title: entry.t || '',
      content: entry.c || '',
      categories: Array.isArray(entry.g) ? entry.g.slice() : [],
      summary: summaryFromText(entry.t),
      score: 0,
      answerCount: 0,
      correctCount: 0,
      deleted: false,
      createdAt: now,
      updatedAt: now,
    });
  }

  function importSeeds(showAlert) {
    const byKey = new Map(
      problems.filter((p) => p.seedKey).map((p) => [p.seedKey, p])
    );
    let added = 0;
    let updated = 0;

    seedList.forEach((entry) => {
      const existing = byKey.get(entry.k);
      if (!existing) {
        problems.push(problemFromSeed(entry));
        added++;
        return;
      }

      // 既存の問題（スコア・正答/回答数はそのまま）に、最新の参考データの
      // 内容（題・本文・カテゴリ）を同期する。index.html側で条文を修正・
      // 追記した場合に、既に読み込み済みの端末でも反映されるようにするため。
      const newArticle = entry.a || '';
      const newTitle = entry.t || '';
      const newContent = entry.c || '';
      const newCategories = Array.isArray(entry.g) ? entry.g.slice() : [];
      const categoriesChanged =
        JSON.stringify(existing.categories || []) !== JSON.stringify(newCategories);

      if (
        existing.title !== newTitle ||
        existing.content !== newContent ||
        existing.article !== newArticle ||
        categoriesChanged
      ) {
        existing.article = newArticle;
        existing.title = newTitle;
        existing.content = newContent;
        existing.categories = newCategories;
        existing.summary = summaryFromText(newTitle);
        existing.updatedAt = Date.now();
        updated++;
      }
    });

    if (added > 0 || updated > 0) saveProblems();
    if (showAlert) {
      const parts = [];
      if (added > 0) parts.push(`追加 ${added} 件`);
      if (updated > 0) parts.push(`更新 ${updated} 件`);
      alert(
        parts.length
          ? `参考データを同期しました（${parts.join('、')}）。`
          : '変更はありませんでした（すでに最新の状態です）。'
      );
    }
    return added + updated;
  }

  /* ===== DOM 取得 ===== */
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  // タブ
  const tabButtons = $$('.tab-btn');
  const pages = $$('.page');

  // A
  const startAllBtn = $('#startAllBtn');
  const startByCatBtn = $('#startByCatBtn');
  const questionContainer = $('#questionContainer');
  const answerContainer = $('#answerContainer');
  const questionMeta = $('#questionMeta');
  const userAnswerInput = $('#userAnswerInput');
  const submitAnswerBtn = $('#submitAnswerBtn');
  const skipBtn = $('#skipBtn');
  const nextBtn = $('#nextBtn');
  const dailyGoalBanner = $('#dailyGoalBanner');
  const dailyGoalText = $('#dailyGoalText');

  // B
  const titleInput = $('#titleInput');
  const contentInput = $('#contentInput');
  const catInput = $('#catInput');
  const saveProblemBtn = $('#saveProblemBtn');
  const loadSeedBtn = $('#loadSeedBtn');
  const seedStatus = $('#seedStatus');
  const seedTotalCount = $('#seedTotalCount');

  // C
  const problemList = $('#problemList');
  const catChips = $('#catChips');
  const catSearchInput = $('#catSearchInput');
  const searchInput = $('#searchInput');
  const clearCatFilterBtn = $('#clearCatFilterBtn');
  const exportJsonBtn = $('#exportJsonBtn');
  const importJsonInput = $('#importJsonInput');
  const purgeDeletedBtn = $('#purgeDeletedBtn');
  const deleteAllBtn = $('#deleteAllBtn');
  const storageInfoEl = $('#storageInfo');

  // D
  const progressCanvas = $('#progressChart');
  const dailyList = $('#dailyList');
  const scoreFilterButtons = $$('.score-filter-btn');

  // 出題条件モーダル
  const catModal = $('#catModal');
  const catModalBody = $('#catModalBody');
  const catModalSearchInput = $('#catModalSearchInput');
  const catModalCancel = $('#catModalCancel');
  const catModalStart = $('#catModalStart');
  const modalScoreChips = $('#modalScoreChips');
  const scoreLimitInput = $('#scoreLimitInput');

  // 編集モーダル
  const editModal = $('#editModal');
  const editTitleInput = $('#editTitleInput');
  const editContentInput = $('#editContentInput');
  const editCatInput = $('#editCatInput');
  const editCancelBtn = $('#editCancelBtn');
  const editSaveBtn = $('#editSaveBtn');
  const editMeta = $('#editMeta');

  if (seedTotalCount) seedTotalCount.textContent = String(seedList.length);

  /* ===== LocalStorage 保存関数 ===== */
  const saveProblems = () => saveJSON(LS_KEYS.PROBLEMS, problems);
  const saveAppState = () => saveJSON(LS_KEYS.APPSTATE, appState);
  const saveDailyStats = () => saveJSON(LS_KEYS.DAILYSTATS, dailyStats);
  const saveCategoryStats = () => saveJSON(LS_KEYS.CATEGORY_STATS, categoryStats);
  const saveStats = () => {
    saveDailyStats();
    saveCategoryStats();
  };

  // 起動のたびに参考データを同期する（未登録分の追加＋既存分の内容更新）。
  // スコア・正答/回答数はここでは変更されない。
  importSeeds(false);

  /* ===== タブ切替 ===== */
  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      tabButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.getAttribute('data-target');
      pages.forEach((p) => p.classList.remove('show'));
      const page = document.querySelector(target);
      if (page) page.classList.add('show');

      if (target === '#tab-a') renderDailyGoal();
      if (target === '#tab-c') renderC();
      if (target === '#tab-d') renderD();
    });
  });

  const rerenderCIfVisible = () => {
    const pageC = document.querySelector('#tab-c');
    if (pageC && pageC.classList.contains('show')) renderC();
  };

  /* ===== B：問題作成 ===== */
  if (saveProblemBtn) {
    saveProblemBtn.addEventListener('click', () => {
      const title = (titleInput?.value || '').trim();
      const content = (contentInput?.value || '').trim();
      if (!title || !content) {
        alert('条文の題と内容を入力してください。');
        return;
      }
      const categories = parseCategories(catInput ? catInput.value : '');
      const now = Date.now();

      const p = normalizeProblem({
        id: uuid(),
        article: '',
        title,
        content,
        categories,
        summary: summaryFromText(title),
        score: 0,
        answerCount: 0,
        correctCount: 0,
        deleted: false,
        createdAt: now,
        updatedAt: now,
      });

      problems.push(p);
      saveProblems();

      if (titleInput) titleInput.value = '';
      if (contentInput) contentInput.value = '';
      if (catInput) catInput.value = '';
      alert('問題を保存しました。（Cタブに反映）');

      rerenderCIfVisible();
    });
  }

  if (loadSeedBtn) {
    loadSeedBtn.addEventListener('click', () => {
      const changed = importSeeds(true);
      if (seedStatus) {
        seedStatus.textContent = `登録済み: ${
          problems.filter((p) => p.seedKey && !p.deleted).length
        } / ${seedList.length} 件（前回の同期での変更: ${changed} 件）`;
      }
      rerenderCIfVisible();
    });
  }

  /* ===== C：編集/確認 ===== */
  function purgeDeletedProblems() {
    const beforeCount = problems.length;
    const deletedCount = problems.filter((p) => p.deleted).length;

    if (deletedCount === 0) {
      alert('完全削除できる問題はありません。');
      return;
    }
    if (
      !confirm(
        `削除済み問題を完全に削除します。\n対象：${deletedCount} 件\n※ この操作は元に戻せません`
      )
    )
      return;

    problems = problems.filter((p) => !p.deleted);
    saveProblems();
    alert(`完全削除が完了しました。\n問題数：${beforeCount} → ${problems.length}`);
    renderC();
  }

  function deleteAllProblems() {
    const total = problems.length;
    if (total === 0) {
      alert('削除できる問題がありません。');
      return;
    }
    if (
      !confirm(
        `登録されているすべての問題（${total}件）を完全に削除します。\nスコアや正答/回答数もすべて失われます。\n※ この操作は元に戻せません`
      )
    )
      return;
    if (!confirm('本当にすべて削除してよろしいですか？（最終確認）')) return;

    problems = [];
    appState.recentQueue = [];
    appState.forcedQueue = [];
    saveProblems();
    saveAppState();

    currentId = null;
    currentPool = [];
    if (questionContainer) {
      questionContainer.innerHTML =
        '<div class="placeholder">「すべてから出題」または「カテゴリを意識して出題」を押してください。</div>';
    }
    if (answerContainer) {
      answerContainer.innerHTML =
        '<div class="placeholder">解答すると、ここに正答と一致率が表示されます。</div>';
    }
    if (questionMeta) questionMeta.textContent = '';

    alert(`すべての問題を削除しました。（${total}件 → 0件）`);
    renderC();
  }

  let currentCatFilter = [];
  let currentSearchQuery = '';
  let currentCatSearchQuery = '';
  const MAX_LIST_ITEMS = 200;

  function problemSearchText(p) {
    return [p.title || '', p.content || '', ...(p.categories || [])]
      .join(' ')
      .toLowerCase();
  }

  function matchesSearchQuery(p, query) {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const text = problemSearchText(p);
    return q.split(/\s+/).every((kw) => text.includes(kw));
  }

  function updateStorageInfo() {
    if (!storageInfoEl) return;
    const bytes = getLocalStorageUsage();
    const percent = (bytes / LOCALSTORAGE_LIMIT) * 100;
    storageInfoEl.textContent = `localStorage使用容量：${formatBytes(bytes)}（約 ${percent.toFixed(
      1
    )}% ） / 登録問題数：${problems.filter((p) => !p.deleted).length}件`;
  }

  function renderC() {
    renderCategoryChips();
    renderProblemList();
    updateStorageInfo();
  }

  function renderCategoryChips() {
    if (!catChips) return;
    const all = new Set();
    problems.filter((p) => !p.deleted).forEach((p) => (p.categories || []).forEach((c) => all.add(c)));
    let cats = Array.from(all).sort((a, b) => a.localeCompare(b, 'ja'));

    const cq = currentCatSearchQuery.trim().toLowerCase();
    if (cq) {
      cats = cats.filter((cat) => cat.toLowerCase().includes(cq) || currentCatFilter.includes(cat));
    }

    catChips.innerHTML = '';
    cats.forEach((cat) => {
      const label = document.createElement('label');
      label.className = 'chip';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = cat;
      cb.checked = currentCatFilter.includes(cat);
      cb.addEventListener('change', () => {
        if (cb.checked) currentCatFilter.push(cat);
        else currentCatFilter = currentCatFilter.filter((c) => c !== cat);
        renderProblemList();
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(cat));
      catChips.appendChild(label);
    });
  }

  if (clearCatFilterBtn) {
    clearCatFilterBtn.addEventListener('click', () => {
      currentCatFilter = [];
      currentCatSearchQuery = '';
      if (catSearchInput) catSearchInput.value = '';
      renderCategoryChips();
      renderProblemList();
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      currentSearchQuery = searchInput.value;
      renderProblemList();
    });
  }

  if (catSearchInput) {
    catSearchInput.addEventListener('input', () => {
      currentCatSearchQuery = catSearchInput.value;
      renderCategoryChips();
    });
  }

  function problemMatchesFilter(p) {
    if (p.deleted) return false;
    if (!matchesSearchQuery(p, currentSearchQuery)) return false;
    if (currentCatFilter.length === 0) return true;
    if (!p.categories || !p.categories.length) return false;
    return p.categories.some((c) => currentCatFilter.includes(c));
  }

  function getProblemById(id) {
    return problems.find((x) => x.id === id) || null;
  }

  function renderProblemList() {
    if (!problemList) return;
    problemList.innerHTML = '';

    const filtered = problems.filter(problemMatchesFilter);
    const display = filtered.slice(0, MAX_LIST_ITEMS);
    const frag = document.createDocumentFragment();

    display.forEach((p, i) => {
      const item = document.createElement('div');
      item.className = 'problem-item';

      const t = document.createElement('div');
      t.className = 'item-title';
      t.textContent = `No.${i + 1} ${p.summary || summaryFromText(p.title)}`;

      const sub = document.createElement('div');
      sub.className = 'item-sub';

      const s1 = document.createElement('span');
      s1.textContent = `スコア: ${(p.score || 0).toFixed(1)}`;

      const s2 = document.createElement('span');
      s2.textContent = `正答/回答: ${p.correctCount || 0}/${p.answerCount || 0}`;

      const s3 = document.createElement('span');
      s3.textContent = (p.categories || []).join(', ');

      const bEdit = document.createElement('button');
      bEdit.className = 'btn small';
      bEdit.textContent = '編集';
      bEdit.addEventListener('click', () => openEditModal(p.id));

      const bDel = document.createElement('button');
      bDel.className = 'btn small';
      bDel.textContent = '削除';
      bDel.addEventListener('click', () => {
        if (!confirm('この問題を削除（ソフト）しますか？')) return;
        p.deleted = true;
        p.updatedAt = Date.now();
        saveProblems();
        renderC();
      });

      sub.appendChild(s1);
      sub.appendChild(s2);
      sub.appendChild(s3);
      sub.appendChild(bEdit);
      sub.appendChild(bDel);

      item.appendChild(t);
      item.appendChild(sub);
      frag.appendChild(item);
    });

    problemList.appendChild(frag);

    if (!filtered.length) {
      const div = document.createElement('div');
      div.className = 'muted';
      div.textContent = '該当する問題がありません。';
      problemList.appendChild(div);
    } else if (filtered.length > MAX_LIST_ITEMS) {
      const info = document.createElement('div');
      info.className = 'muted';
      info.textContent = `※${MAX_LIST_ITEMS}件まで表示しています（全${filtered.length}件）。カテゴリで絞り込むとさらに表示できます。`;
      problemList.appendChild(info);
    }
  }

  /* ===== Cタブ：エクスポート ===== */
  if (exportJsonBtn) {
    exportJsonBtn.addEventListener('click', () => {
      if (!catChips) return;
      const selectedCats = Array.from(
        catChips.querySelectorAll('input[type=checkbox]:checked')
      ).map((cb) => cb.value);

      if (selectedCats.length === 0) {
        if (!confirm('カテゴリが選択されていません。全ての問題をエクスポートしますか？')) return;
      }

      const filteredProblems = problems.filter(
        (p) =>
          !p.deleted &&
          (selectedCats.length === 0 ? true : (p.categories || []).some((c) => selectedCats.includes(c)))
      );

      const blob = new Blob(
        [JSON.stringify({ problems: filteredProblems, dailyStats, categoryStats }, null, 2)],
        { type: 'application/json' }
      );

      const d = new Date();
      const name = `theory_export_${d.getFullYear()}${String(d.getMonth() + 1).padStart(
        2,
        '0'
      )}${String(d.getDate()).padStart(2, '0')}.json`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);

      alert(`選択したカテゴリ（${selectedCats.join(', ') || '全て'}）の問題をエクスポートしました。`);
    });
  }

  if (importJsonInput) {
    importJsonInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);

        if (Array.isArray(data.problems)) {
          const map = new Map(problems.map((p) => [p.id, p]));
          data.problems.forEach((np) => {
            normalizeProblem(np);
            const old = map.get(np.id);
            if (old) {
              np.score = old.score;
              np.answerCount = old.answerCount;
              np.correctCount = old.correctCount;
              np.updatedAt = Date.now();
              np.categories = Array.from(
                new Set([...(old.categories || []), ...(np.categories || [])])
              );
            }
            map.set(np.id, np);
          });
          problems = Array.from(map.values()).map(normalizeProblem);
        }
        if (data.dailyStats && typeof data.dailyStats === 'object') {
          dailyStats = { ...dailyStats, ...data.dailyStats };
        }
        if (data.categoryStats && typeof data.categoryStats === 'object') {
          categoryStats = { ...categoryStats, ...data.categoryStats };
        }

        saveProblems();
        saveStats();
        rerenderCIfVisible();
        alert('インポートしました。');
      } catch (err) {
        console.error(err);
        alert('JSONの読み込みに失敗しました。');
      } finally {
        importJsonInput.value = '';
      }
    });
  }

  if (purgeDeletedBtn) {
    purgeDeletedBtn.addEventListener('click', () => purgeDeletedProblems());
  }
  if (deleteAllBtn) {
    deleteAllBtn.addEventListener('click', () => deleteAllProblems());
  }

  /* ===== 編集モーダル ===== */
  let editingId = null;

  function openEditModal(id) {
    const p = getProblemById(id);
    if (!p || !editModal) return;

    editingId = id;
    editModal.classList.remove('hidden');
    editModal.setAttribute('aria-hidden', 'false');

    if (editCatInput) editCatInput.value = (p.categories || []).join(', ');
    if (editTitleInput) editTitleInput.value = p.title || '';
    if (editContentInput) editContentInput.value = p.content || '';

    if (editMeta) {
      editMeta.textContent = `正答: ${p.correctCount || 0} / 回答: ${p.answerCount || 0} / スコア: ${(
        p.score || 0
      ).toFixed(1)}`;
    }
  }

  function closeEditModal() {
    editingId = null;
    if (!editModal) return;
    editModal.classList.add('hidden');
    editModal.setAttribute('aria-hidden', 'true');
  }

  if (editCancelBtn) editCancelBtn.addEventListener('click', () => closeEditModal());
  if (editSaveBtn) {
    editSaveBtn.addEventListener('click', () => {
      const p = getProblemById(editingId);
      if (!p) return;

      const title = (editTitleInput?.value || '').trim();
      const content = (editContentInput?.value || '').trim();
      if (!title || !content) {
        alert('条文の題と内容を入力してください。');
        return;
      }

      p.categories = parseCategories(editCatInput ? editCatInput.value : '');
      p.title = title;
      p.content = content;
      p.summary = summaryFromText(title);
      p.updatedAt = Date.now();

      saveProblems();
      closeEditModal();
      renderC();
    });
  }

  document.querySelectorAll('.modal .modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', () => {
      if (catModal && !catModal.classList.contains('hidden')) {
        catModal.classList.add('hidden');
        catModal.setAttribute('aria-hidden', 'true');
      }
      if (editModal && !editModal.classList.contains('hidden')) closeEditModal();
    });
  });

  /* ===== A：出題・採点 ===== */
  let currentPool = [];
  let currentId = null;
  let answered = false;

  const DAILY_GOAL = 100;

  function renderDailyGoal() {
    if (!dailyGoalText) return;
    const correctToday = dailyStats[todayKey()]?.correct || 0;
    const remaining = Math.max(0, DAILY_GOAL - correctToday);
    if (remaining === 0) {
      dailyGoalText.textContent = '本日の目標を達成しました！🎉';
      dailyGoalBanner?.classList.add('achieved');
    } else {
      dailyGoalText.textContent = `本日の目標まであと${remaining}問！`;
      dailyGoalBanner?.classList.remove('achieved');
    }
  }

  function getCurrentProblem() {
    return getProblemById(currentId);
  }

  if (startAllBtn) {
    startAllBtn.addEventListener('click', () => startSession({}));
  }
  if (startByCatBtn) {
    startByCatBtn.addEventListener('click', () => openConditionModal());
  }

  function openConditionModal() {
    if (!catModal || !catModalBody) return;
    catModalBody.innerHTML = '';

    const set = new Set();
    problems.filter((p) => !p.deleted).forEach((p) => (p.categories || []).forEach((c) => set.add(c)));
    const cats = Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));

    if (!cats.length) {
      const div = document.createElement('div');
      div.className = 'muted';
      div.textContent = 'カテゴリがありません。Bタブで作成してください。';
      catModalBody.appendChild(div);
    } else {
      cats.forEach((cat) => {
        const label = document.createElement('label');
        label.className = 'chip';
        label.dataset.cat = cat;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = cat;
        label.appendChild(cb);
        label.appendChild(document.createTextNode(cat));
        catModalBody.appendChild(label);
      });
    }

    if (catModalSearchInput) catModalSearchInput.value = '';
    filterModalCategoryChips();

    catModal.classList.remove('hidden');
    catModal.setAttribute('aria-hidden', 'false');
  }

  function filterModalCategoryChips() {
    if (!catModalBody) return;
    const q = (catModalSearchInput?.value || '').trim().toLowerCase();
    catModalBody.querySelectorAll('label.chip').forEach((label) => {
      const cat = label.dataset.cat || '';
      const cb = label.querySelector('input[type=checkbox]');
      const show = !q || cat.toLowerCase().includes(q) || (cb && cb.checked);
      label.style.display = show ? '' : 'none';
    });
  }

  if (catModalSearchInput) catModalSearchInput.addEventListener('input', filterModalCategoryChips);

  if (scoreLimitInput) {
    ['input', 'focus'].forEach((ev) => {
      scoreLimitInput.addEventListener(ev, () => {
        const limitRadio = modalScoreChips?.querySelector('input[name="scoreFilter"][value="limit"]');
        if (limitRadio) limitRadio.checked = true;
      });
    });
  }

  if (catModalCancel) {
    catModalCancel.addEventListener('click', () => {
      if (catModal) {
        catModal.classList.add('hidden');
        catModal.setAttribute('aria-hidden', 'true');
      }
    });
  }

  if (catModalStart) {
    catModalStart.addEventListener('click', () => {
      if (!catModalBody) return;

      const categories = Array.from(
        catModalBody.querySelectorAll('input[type=checkbox]:checked')
      ).map((c) => c.value);

      let maxScore = null;
      const checkedScore = modalScoreChips?.querySelector('input[name="scoreFilter"]:checked');
      if (checkedScore && checkedScore.value === 'limit') {
        maxScore = Number(scoreLimitInput?.value);
        if (Number.isNaN(maxScore)) maxScore = null;
      }

      if (catModal) {
        catModal.classList.add('hidden');
        catModal.setAttribute('aria-hidden', 'true');
      }

      startSession({ categories, maxScore });
    });
  }

  function startSession({ categories, maxScore } = {}) {
    let ids = problems
      .filter((p) => {
        if (p.deleted) return false;
        if (categories && categories.length) {
          if (!p.categories || !p.categories.length) return false;
          if (!p.categories.some((c) => categories.includes(c))) return false;
        }
        if (typeof maxScore === 'number') {
          const s = typeof p.score === 'number' ? p.score : 0;
          if (s > maxScore) return false;
        }
        return true;
      })
      .map((p) => p.id);

    if (!ids.length) {
      alert('出題できる問題がありません。条件を変えて再度お試しください。');
      return;
    }

    currentPool = ids;
    currentId = null;
    appState.recentQueue = [];
    appState.forcedQueue = [];
    saveAppState();

    renderQuestion(nextQuestionId());
  }

  const weightOf = (p) => 1 / (1 + Math.max(0, p.score || 0));

  function nextQuestionId() {
    appState.forcedQueue.forEach((it) => (it.delay--));
    const idx = appState.forcedQueue.findIndex((it) => it.delay <= 0);
    if (idx >= 0) {
      const ready = appState.forcedQueue.splice(idx, 1)[0];
      if (currentPool.includes(ready.id)) {
        appState.recentQueue.push(ready.id);
        appState.recentQueue = appState.recentQueue.slice(-5);
        saveAppState();
        return ready.id;
      }
    }

    const recent = new Set(appState.recentQueue);
    const cand = currentPool.filter((id) => !recent.has(id));
    const list = cand.length ? cand : currentPool;
    const items = list.map((id) => ({ id, w: weightOf(getProblemById(id) || {}) }));
    const total = items.reduce((s, x) => s + x.w, 0);
    let r = Math.random() * total;

    for (const it of items) {
      if ((r -= it.w) <= 0) {
        appState.recentQueue.push(it.id);
        appState.recentQueue = appState.recentQueue.slice(-5);
        saveAppState();
        return it.id;
      }
    }

    const fb = items[0]?.id ?? currentPool[0];
    appState.recentQueue.push(fb);
    appState.recentQueue = appState.recentQueue.slice(-5);
    saveAppState();
    return fb;
  }

  function renderQuestion(id) {
    const p = getProblemById(id);
    if (!p || !questionContainer) return;
    currentId = id;
    answered = false;

    if (questionMeta) {
      questionMeta.textContent = `スコア: ${(p.score || 0).toFixed(1)} / 正答/回答: ${
        p.correctCount || 0
      }/${p.answerCount || 0}${p.article ? ` / ${p.article}` : ''}`;
    }

    const { bigLines, skeletonLines } = splitContentLines(p.content);

    let qHtml = `<div class="question-title">${escapeHTML(p.title)}</div>`;
    if (bigLines.length) {
      qHtml += `<div class="question-outline">${bigLines
        .map((l) => `<div>${escapeHTML(l)}</div>`)
        .join('')}</div>`;
    }
    questionContainer.innerHTML = qHtml;

    if (answerContainer) {
      answerContainer.innerHTML = '<div class="placeholder">解答すると、ここに正答と一致率が表示されます。</div>';
    }
    if (userAnswerInput) {
      userAnswerInput.disabled = false;
      if (skeletonLines.length) {
        userAnswerInput.value = skeletonLines.map((l) => `${l}\n\n`).join('');
        userAnswerInput.focus();
        const firstBlankPos = skeletonLines[0].length + 1;
        userAnswerInput.setSelectionRange(firstBlankPos, firstBlankPos);
      } else {
        userAnswerInput.value = '';
        userAnswerInput.focus();
      }
    }
    if (submitAnswerBtn) submitAnswerBtn.classList.remove('hidden');
    if (skipBtn) skipBtn.classList.remove('hidden');
    if (nextBtn) nextBtn.classList.add('hidden');

    questionContainer.scrollTop = 0;
  }

  function applyMark(p, mark) {
    if (!p) return;

    let d = 0;
    if (mark === 'o') d = +1;
    else if (mark === 'd') d = -0.5;
    else if (mark === 'x') d = -1;

    p.score = clamp((p.score || 0) + d, -5, +10);
    p.answerCount = (p.answerCount || 0) + 1;
    if (mark === 'o') p.correctCount = (p.correctCount || 0) + 1;
    p.updatedAt = Date.now();

    if (mark === 'x') {
      appState.forcedQueue.push({ id: p.id, delay: 5 });
    }

    const dk = todayKey();
    if (!dailyStats[dk]) dailyStats[dk] = { correct: 0, total: 0 };
    dailyStats[dk].total += 1;
    if (mark === 'o') dailyStats[dk].correct += 1;

    (p.categories || []).forEach((cat) => {
      if (!categoryStats[cat]) categoryStats[cat] = { correct: 0, total: 0 };
      categoryStats[cat].total += 1;
      if (mark === 'o') categoryStats[cat].correct += 1;
    });

    saveProblems();
    saveStats();
    saveAppState();

    renderD();
    renderDailyGoal();
  }

  const MARK_LABEL = { o: '〇', d: '△', x: '×' };

  function gradeCurrent() {
    const p = getCurrentProblem();
    if (!p || answered) return;
    answered = true;

    const rawUserText = userAnswerInput ? userAnswerInput.value : '';
    const userText = stripLabelLines(rawUserText);
    const { answerLines } = splitContentLines(p.content);
    const answerTarget = answerLines.length ? answerLines.join('\n') : p.content;
    const percent = similarityPercent(userText, answerTarget);
    const mark = markFromPercent(percent);

    applyMark(p, mark);

    if (answerContainer) {
      answerContainer.innerHTML = `
        <div class="grade-result mark-${mark}">
          一致率: ${percent.toFixed(1)}% → 判定: ${MARK_LABEL[mark]}
        </div>
        <div class="answer-content">${escapeHTML(p.content)}</div>
      `;
    }
    if (userAnswerInput) userAnswerInput.disabled = true;
    if (submitAnswerBtn) submitAnswerBtn.classList.add('hidden');
    if (skipBtn) skipBtn.classList.add('hidden');
    if (nextBtn) nextBtn.classList.remove('hidden');
  }

  function skipCurrent() {
    const p = getCurrentProblem();
    if (!p || answered) return;
    answered = true;

    if (answerContainer) {
      answerContainer.innerHTML = `
        <div class="grade-result">スキップしました（採点なし）</div>
        <div class="answer-content">${escapeHTML(p.content)}</div>
      `;
    }
    if (userAnswerInput) userAnswerInput.disabled = true;
    if (submitAnswerBtn) submitAnswerBtn.classList.add('hidden');
    if (skipBtn) skipBtn.classList.add('hidden');
    if (nextBtn) nextBtn.classList.remove('hidden');
  }

  if (submitAnswerBtn) submitAnswerBtn.addEventListener('click', gradeCurrent);
  if (skipBtn) skipBtn.addEventListener('click', skipCurrent);
  if (nextBtn) nextBtn.addEventListener('click', () => renderQuestion(nextQuestionId()));

  if (userAnswerInput) {
    userAnswerInput.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!answered) gradeCurrent();
        else renderQuestion(nextQuestionId());
      }
    });
  }

  /* ===== D：記録 ===== */
  let progressChart = null;
  let currentScoreThreshold = 3;

  scoreFilterButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const th = Number(btn.getAttribute('data-threshold') || '3');
      currentScoreThreshold = th;
      scoreFilterButtons.forEach((b) => b.classList.toggle('primary', b === btn));
      renderCategoryChart();
    });
  });

  function renderD() {
    renderCategoryChart();
    renderDailyList();
  }

  function renderCategoryChart() {
    if (!progressCanvas || !window.Chart) return;

    const totals = {};
    const counts = {};
    problems
      .filter((p) => !p.deleted)
      .forEach((p) => {
        const s = typeof p.score === 'number' ? p.score : 0;
        (p.categories || []).forEach((cat) => {
          if (!cat) return;
          totals[cat] = (totals[cat] || 0) + 1;
          if (s >= currentScoreThreshold) counts[cat] = (counts[cat] || 0) + 1;
        });
      });

    const cats = Object.keys(totals).sort((a, b) => a.localeCompare(b, 'ja'));
    const labels = cats.length ? cats : ['(データなし)'];
    const dataValues = cats.length ? cats.map((c) => ((counts[c] || 0) / totals[c]) * 100) : [0];

    const data = {
      labels,
      datasets: [
        {
          label: `スコア${currentScoreThreshold}以上の割合`,
          data: dataValues,
        },
      ],
    };

    const options = {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { autoSkip: false, maxRotation: 60, minRotation: 40 } },
        y: {
          beginAtZero: true,
          min: 0,
          max: 100,
          ticks: { precision: 0, callback: (v) => `${v}%` },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => `${ctx.parsed.y.toFixed(1)}%` } },
      },
    };

    if (progressChart) {
      progressChart.destroy();
      progressChart = null;
    }
    progressChart = new Chart(progressCanvas, { type: 'bar', data, options });
  }

  function renderDailyList() {
    if (!dailyList) return;
    dailyList.innerHTML = '';

    const today = new Date();
    for (let i = 0; i < 30; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;

      const v = dailyStats[key] || { correct: 0, total: 0 };

      const row = document.createElement('div');
      row.className = 'daily-item';

      const left = document.createElement('div');
      left.textContent = key;

      const right = document.createElement('div');
      right.textContent = `${v.correct} / ${v.total}`;

      row.appendChild(left);
      row.appendChild(right);
      dailyList.appendChild(row);
    }
  }

  /* ===== 初期描画 ===== */
  window.addEventListener('beforeunload', () => {
    saveProblems();
    saveStats();
    saveAppState();
  });

  if (seedStatus) {
    seedStatus.textContent = `登録済み: ${
      problems.filter((p) => p.seedKey && !p.deleted).length
    } / ${seedList.length} 件`;
  }

  renderDailyGoal();
})();

/* ===== localStorage 使用量ユーティリティ ===== */
function getLocalStorageUsage() {
  let total = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const val = localStorage.getItem(key);
    total += (key ? key.length : 0) + (val ? val.length : 0);
  }
  return total;
}

function formatBytes(bytes) {
  const kb = bytes / 1024;
  if (kb < 1024) return kb.toFixed(2) + ' KB';
  return (kb / 1024).toFixed(2) + ' MB';
}

const LOCALSTORAGE_LIMIT = 5 * 1024 * 1024;
