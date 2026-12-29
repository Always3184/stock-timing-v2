/* 주식 매매 타이밍 v2 — 앱 로직
 * GitHub Pages: stock-data/snapshot.json을 fetch하고, 암호화폐 공포탐욕은
 *               api.alternative.me 실시간 갱신을 시도한다(실패 시 스냅샷 값 유지).
 * v2: 5단계 등급 · 10년 백테스트 승률 카드 · ATR 동적 손절 · 거시 레짐 확장 · 종목 유형 필터
 */
(() => {
  'use strict';

  const FAV_PREFIX = 'stock_timing.fav.';
  const SS_LAST = 'stock_timing.v2.last_symbol';
  const SS_TAB = 'stock_timing.v2.tab';
  const PAD = { l: 6, r: 74, t: 10, b: 20 };
  const RSI_PAD = { l: 6, r: 74, t: 8, b: 14 };
  const ZOOM_SIZES = [30, 40, 60, 90, 120, 180, 260];
  const TAB_IDS = ['summary', 'chart', 'macro', 'score', 'backtest'];
  const FNG_ORDER = ['KOSPI', 'KOSDAQ', 'CRYPTO', 'NASDAQ', 'DOW'];

  const GRADE_ORDER = ['S', 'A', 'KNIFE', 'TRIM', 'RISK', 'WATCH', 'CASH'];
  const GRADE_VIEW = {
    S: { emoji: '🟣', name: 'S 강력 매수', short: 'S' },
    A: { emoji: '🔵', name: 'A 분할 매수', short: 'A' },
    KNIFE: { emoji: '⚪', name: '관망 · 칼날 주의', short: '칼날' },
    WATCH: { emoji: '⚪', name: '관망', short: '관망' },
    TRIM: { emoji: '🟠', name: '차익 경계', short: '차익' },
    RISK: { emoji: '🔴', name: '위험 · 추세 이탈', short: '위험' },
    CASH: { emoji: '🏦', name: '현금성 파킹', short: '현금' },
  };
  const GRADE_DOT_VAR = {
    S: '--g-s', A: '--g-a', KNIFE: '--g-watch', WATCH: '--g-watch',
    TRIM: '--g-trim', RISK: '--g-risk', CASH: '--g-cash',
  };
  const TYPE_ORDER = ['stock', 'etf', 'leverage', 'cash'];
  const TYPE_NAME = { stock: '개별주', etf: '인덱스·배당 ETF', leverage: '레버리지 ETF', cash: '현금성' };
  const BADGE_NAME = { insufficient: '표본 부족', ref: '참고용', ok: '정식', strong: '정식 · N≥100' };
  const HORIZONS = ['20', '60', '120'];
  const HNAME = { '20': '+20일', '60': '+60일', '120': '+120일' };

  let SNAP = null;
  let liveCryptoAt = null;
  let dragState = null;

  const state = {
    symbol: null,
    tab: 'summary',
    fngTab: 'KOSPI',
    gradeFilter: 'ALL',
    typeFilter: 'ALL',
    chart: {
      size: 120,
      end: null,
      hover: null,
      overlays: { ma: true, bb: true, sig: true, lvl: true },
    },
  };

  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------
  // 포맷 도우미
  // ---------------------------------------------------------------------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtPrice(v, cur) {
    if (v == null || !isFinite(v)) return '—';
    if (cur === 'KRW') return '₩' + Math.round(v).toLocaleString('ko-KR');
    return '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtAxis(v, cur) {
    if (v == null || !isFinite(v)) return '—';
    if (cur === 'KRW') return Math.round(v).toLocaleString('ko-KR');
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtSignedAbs(v, cur) {
    const sign = v > 0 ? '+' : (v < 0 ? '−' : '');
    const abs = Math.abs(v);
    if (cur === 'KRW') return sign + Math.round(abs).toLocaleString('ko-KR');
    return sign + abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtPct(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    const d = digits == null ? 1 : digits;
    return (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%';
  }
  function fmtCondVal(v) {
    if (v == null || !isFinite(v)) return '—';
    return (Math.round(v * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
  }
  function arrowOf(v) {
    return v > 0 ? '▲' : (v < 0 ? '▼' : '•');
  }
  function chgClass(v) {
    return v > 0 ? 'up' : (v < 0 ? 'down' : '');
  }
  function stateCls(st) {
    return st === '매수' ? 'buy' : (st === '회피' ? 'sell' : 'warn');
  }
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function ratingFor(score) {
    if (score <= 24) return '극단공포';
    if (score <= 44) return '공포';
    if (score <= 55) return '중립';
    if (score <= 75) return '탐욕';
    return '극단탐욕';
  }
  function ratingVar(score) {
    if (score <= 24) return '--fall';
    if (score <= 44) return '--ma20';
    if (score <= 55) return '--quiet';
    if (score <= 75) return '--warn';
    return '--sell';
  }

  // ---------------------------------------------------------------------
  // 현재 종목 · 필터 · 관심종목(localStorage 개별 키)
  // ---------------------------------------------------------------------
  function curStock() {
    return SNAP && SNAP.stocks ? SNAP.stocks[state.symbol] : null;
  }
  function isFav(sym) {
    try { return localStorage.getItem(FAV_PREFIX + sym) === '1'; } catch (e) { return false; }
  }
  function setFav(sym, on) {
    try {
      if (on) localStorage.setItem(FAV_PREFIX + sym, '1');
      else localStorage.removeItem(FAV_PREFIX + sym);
    } catch (e) { /* 저장 불가 환경 무시 */ }
  }
  function gradeOf(sym) {
    const s = SNAP && SNAP.stocks ? SNAP.stocks[sym] : null;
    return s ? s.grade : 'WATCH';
  }
  function passesFilter(w, opts) {
    const g = gradeOf(w.symbol);
    if (!(opts && opts.ignoreGrade) && state.gradeFilter !== 'ALL' && g !== state.gradeFilter) return false;
    if (!(opts && opts.ignoreType) && state.typeFilter !== 'ALL' && w.type !== state.typeFilter) return false;
    return true;
  }
  function filteredWatchlist() {
    return SNAP.watchlist.filter((w) => passesFilter(w));
  }
  function orderedWatchlist() {
    const wl = filteredWatchlist();
    return wl.filter((w) => isFav(w.symbol)).concat(wl.filter((w) => !isFav(w.symbol)));
  }

  function renderFilters() {
    const gradeBox = $('gradeFilter');
    const typeBox = $('typeFilter');
    if (!gradeBox || !typeBox) return;

    const gradeCount = {};
    SNAP.watchlist.forEach((w) => {
      if (state.typeFilter !== 'ALL' && w.type !== state.typeFilter) return;
      const g = gradeOf(w.symbol);
      gradeCount[g] = (gradeCount[g] || 0) + 1;
    });
    const typeCount = {};
    SNAP.watchlist.forEach((w) => {
      const g = gradeOf(w.symbol);
      if (state.gradeFilter !== 'ALL' && g !== state.gradeFilter) return;
      typeCount[w.type] = (typeCount[w.type] || 0) + 1;
    });

    const gradeBtns = ['ALL'].concat(GRADE_ORDER).map((g) => {
      const label = g === 'ALL' ? '전체' : (GRADE_VIEW[g].emoji + ' ' + GRADE_VIEW[g].name);
      const cnt = g === 'ALL' ? SNAP.watchlist.filter((w) => state.typeFilter === 'ALL' || w.type === state.typeFilter).length : (gradeCount[g] || 0);
      const pressed = state.gradeFilter === g;
      return '<button type="button" class="f-chip' + (cnt === 0 && g !== 'ALL' ? ' zero' : '') + '" data-gf="' + g + '" aria-pressed="' + pressed + '">' +
        (g !== 'ALL' && GRADE_DOT_VAR[g] ? '<i class="gdot" style="background:var(' + GRADE_DOT_VAR[g] + ')"></i>' : '') +
        '<span>' + esc(label) + '</span><span class="cnt">' + cnt + '</span></button>';
    }).join('');

    const typeBtns = ['ALL'].concat(TYPE_ORDER).map((t) => {
      const label = t === 'ALL' ? '전체' : TYPE_NAME[t];
      const cnt = t === 'ALL' ? SNAP.watchlist.filter((w) => state.gradeFilter === 'ALL' || gradeOf(w.symbol) === state.gradeFilter).length : (typeCount[t] || 0);
      const pressed = state.typeFilter === t;
      return '<button type="button" class="f-chip' + (cnt === 0 && t !== 'ALL' ? ' zero' : '') + '" data-tf="' + t + '" aria-pressed="' + pressed + '">' +
        '<span>' + esc(label) + '</span><span class="cnt">' + cnt + '</span></button>';
    }).join('');

    gradeBox.innerHTML = gradeBtns;
    typeBox.innerHTML = typeBtns;
    gradeBox.querySelectorAll('[data-gf]').forEach((b) => {
      b.addEventListener('click', () => setFilter('gradeFilter', b.dataset.gf));
    });
    typeBox.querySelectorAll('[data-tf]').forEach((b) => {
      b.addEventListener('click', () => setFilter('typeFilter', b.dataset.tf));
    });
  }

  function setFilter(key, val) {
    state[key] = val;
    renderFilters();
    const list = filteredWatchlist();
    if (list.length && !list.some((w) => w.symbol === state.symbol)) {
      selectSymbol(list[0].symbol);
    } else {
      renderChips();
    }
  }

  function renderChips() {
    const box = $('stockChips');
    const items = orderedWatchlist();
    if (!items.length) {
      box.innerHTML = '<p class="empty-chips">이 필터에 맞는 종목이 없습니다. 다른 등급·유형을 골라 보세요.</p>';
      return;
    }
    box.innerHTML = items.map((w) => {
      const fav = isFav(w.symbol);
      const active = w.symbol === state.symbol;
      const g = gradeOf(w.symbol);
      return '<button type="button" class="chip' + (fav ? ' fav' : '') + '" data-sym="' + esc(w.symbol) + '" aria-pressed="' + active + '">' +
        (fav ? '<svg class="glyph" aria-hidden="true"><use href="#glyph-star"></use></svg>' : '<i class="gdot" style="background:var(' + (GRADE_DOT_VAR[g] || '--g-watch') + ')"></i>') +
        '<span>' + esc(w.name) + '</span></button>';
    }).join('');
    box.querySelectorAll('button[data-sym]').forEach((b) => {
      b.addEventListener('click', () => selectSymbol(b.dataset.sym));
    });
  }

  function selectSymbol(sym) {
    if (!SNAP.stocks[sym]) return;
    state.symbol = sym;
    try { sessionStorage.setItem(SS_LAST, sym); } catch (e) { /* ignore */ }
    state.chart.end = null;
    state.chart.hover = null;
    renderChips();
    hideSuggest();
    const inp = $('stockSearch');
    if (inp) { inp.value = ''; $('clearSearch').hidden = true; inp.blur(); }
    switchTab(state.tab);
  }

  // ---------------------------------------------------------------------
  // 종목 검색 자동완성
  // ---------------------------------------------------------------------
  function searchMatches(q) {
    const s = q.trim().toLowerCase();
    const wl = SNAP.watchlist;
    if (!s) return wl;
    return wl.filter((w) => w.name.toLowerCase().includes(s) || w.symbol.toLowerCase().includes(s));
  }
  function renderSuggest(showAll) {
    const box = $('suggest');
    const inp = $('stockSearch');
    const q = inp.value.trim();
    if (!q && !showAll) { hideSuggest(); return; }
    const list = searchMatches(q);
    if (!list.length) {
      box.innerHTML = '<p class="empty">검색 결과가 없습니다</p>';
    } else {
      box.innerHTML = list.map((w) => {
        const fav = isFav(w.symbol);
        const g = gradeOf(w.symbol);
        return '<button type="button" role="option" data-sym="' + esc(w.symbol) + '" aria-selected="' + (w.symbol === state.symbol) + '">' +
          (fav ? '<svg class="glyph" aria-hidden="true"><use href="#glyph-star"></use></svg>' : '<i class="gdot" style="background:var(' + (GRADE_DOT_VAR[g] || '--g-watch') + ')"></i>') +
          '<span>' + esc(w.name) + '</span>' +
          '<span class="s-mkt">' + esc(w.typeLabel) + '</span>' +
          '<span class="s-sym">' + esc(w.symbol) + '</span></button>';
      }).join('');
    }
    box.hidden = false;
    inp.setAttribute('aria-expanded', 'true');
    box.querySelectorAll('button[data-sym]').forEach((b) => {
      b.addEventListener('click', () => selectSymbol(b.dataset.sym));
    });
  }
  function hideSuggest() {
    const box = $('suggest');
    if (!box) return;
    box.hidden = true;
    const inp = $('stockSearch');
    if (inp) inp.setAttribute('aria-expanded', 'false');
  }
  function bindSearch() {
    const inp = $('stockSearch');
    const clear = $('clearSearch');
    inp.addEventListener('input', () => {
      clear.hidden = !inp.value;
      renderSuggest(true);
    });
    inp.addEventListener('focus', () => renderSuggest(!!inp.value));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const list = searchMatches(inp.value);
        if (list.length) selectSymbol(list[0].symbol);
      } else if (e.key === 'Escape') {
        hideSuggest();
      }
    });
    clear.addEventListener('click', () => {
      inp.value = '';
      clear.hidden = true;
      inp.focus();
      renderSuggest(false);
    });
    document.addEventListener('pointerdown', (e) => {
      const wrap = document.querySelector('.search-wrap');
      if (wrap && !wrap.contains(e.target)) hideSuggest();
    });
  }

  // ---------------------------------------------------------------------
  // 탭
  // ---------------------------------------------------------------------
  function switchTab(tab) {
    if (!TAB_IDS.includes(tab)) tab = 'summary';
    state.tab = tab;
    try { sessionStorage.setItem(SS_TAB, tab); } catch (e) { /* ignore */ }
    document.querySelectorAll('#tabs [data-tab]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    });
    TAB_IDS.forEach((t) => { $('panel-' + t).hidden = t !== tab; });
    if (tab === 'summary') renderSummary();
    else if (tab === 'chart') renderChartTab();
    else if (tab === 'macro') renderMacro();
    else if (tab === 'score') renderScore();
    else if (tab === 'backtest') renderBacktest();
  }

  // ---------------------------------------------------------------------
  // 1) 요약 탭
  // ---------------------------------------------------------------------
  function condTile(x, kind) {
    return '<div class="tile cond ' + (x.ok ? 'ok-' + kind : '') + '">' +
      '<div class="cond-top"><span class="cond-lbl">' + esc(x.label) + '</span>' +
      (x.ok ? '<svg class="glyph" aria-hidden="true"><use href="#glyph-check"></use></svg>' : '') +
      '</div>' +
      '<p class="cond-val ' + (x.ok ? kind + '-c' : '') + '">' + fmtCondVal(x.val) + '</p></div>';
  }

  function signalRows(signals, cur, limit) {
    const list = (signals || []).slice(0, limit || 8);
    return list.map((x) => {
      const g = x.grade || (x.type === 'BUY' ? 'S' : 'TRIM');
      return '<div class="sig-row">' +
        '<span class="sig-date">' + esc(x.t) + '</span>' +
        '<span class="pill pill-sm g-' + esc(g) + '">' + esc(x.tag) + '</span>' +
        '<span class="sig-price">' + fmtPrice(x.price, cur) + '</span>' +
        '<span class="sig-str">' + esc(x.strength || '') + '</span></div>';
    }).join('');
  }

  function btCardHtml(s) {
    const bt = SNAP.backtest;
    const v = s.verdict;
    if (v.grade === 'CASH') {
      return '<div class="card" id="btCard">' +
        '<div class="card-hd"><h2 class="card-title">10년 백테스트 승률 · 현금성</h2><span class="card-meta">기준일 ' + esc(bt.as_of) + '</span></div>' +
        '<p class="card-meta">현금성 파킹 자산(SGOV 등)은 매수·매도 타이밍 등급과 백테스트 통계 대상에서 제외했습니다.</p>' +
        '</div>';
    }
    const poolKey = s.type === 'leverage' ? 'lev' : 'main';
    const pool = bt.pools[poolKey];
    const ts = pool.tiers[v.grade] || {};
    const base = pool.baseline;
    const bts = bt.stocks[s.symbol];
    const own = bts && bts.tiers ? bts.tiers[v.grade] : null;

    let hHtml = '';
    HORIZONS.forEach((h) => {
      const st = ts[h];
      if (!st || !st.n) {
        hHtml += '<div class="bt-h"><div class="bt-h-top"><span class="bt-h-lbl">' + HNAME[h] + '</span><span class="bt-badge insufficient">표본 없음</span></div></div>';
        return;
      }
      if (st.badge === 'insufficient') {
        hHtml += '<div class="bt-h"><div class="bt-h-top"><span class="bt-h-lbl">' + HNAME[h] + '</span><span class="bt-badge insufficient">표본 부족</span></div>' +
          '<p class="bt-hidden">N=' + st.n + ' — 표본이 5개 미만이라 숫자를 숨깁니다</p></div>';
        return;
      }
      const ci = st.ci95 ? st.ci95[0] + '~' + st.ci95[1] + '%' : '—';
      hHtml += '<div class="bt-h">' +
        '<div class="bt-h-top"><span class="bt-h-lbl">' + HNAME[h] + '</span><span class="bt-badge ' + st.badge + '">' + (BADGE_NAME[st.badge] || '') + ' · N=' + st.n + '</span></div>' +
        '<p class="bt-h-win">승률 ' + st.win + '%<small>윌슨 95% CI ' + ci + '</small></p>' +
        '<div class="bt-h-sub"><span>평균 ' + fmtPct(st.avg) + '</span><span>중앙 ' + fmtPct(st.med) + '</span><span>평균 MDD ' + st.mdd_avg + '%</span><span>최악 MDD ' + st.mdd_worst + '%</span><span>독립 사건 ' + st.months + '개월</span></div>' +
        '</div>';
    });

    const st20 = ts['20'];
    let baseLine = '';
    if (st20 && st20.badge !== 'insufficient' && base && base['20']) {
      const diff = st20.win - base['20'].win;
      baseLine = '<p class="bt-base">기준(아무 날이나 진입) <strong>+20일 ' + base['20'].win + '% / ' + fmtPct(base['20'].avg) + '</strong> → 이 등급 승률 우위 <strong>' +
        (diff > 0 ? '+' : '') + diff.toFixed(1) + '%p</strong> · 독립 사건 ≈ <strong>' + st20.months + '개월</strong> (같은 날 여러 종목 신호는 1사건으로 셈)</p>';
    }
    let oosLine = '';
    if (ts.oos && ts.oos['20']) {
      const o = ts.oos['20'];
      oosLine = '<p class="bt-base">최근 2년(2024~) 분할검증(OOS): +20일 승률 <strong>' + o.win + '%</strong> (N=' + o.n + ', 평균 ' + fmtPct(o.avg) + ')</p>';
    }
    let ownLine = '';
    if (own && own['20']) {
      const o = own['20'];
      if (o.badge === 'insufficient') {
        ownLine = '<p class="bt-own">이 종목 자체 표본: N=' + o.n + ' · <strong>표본 부족</strong> — 통계로 쓰지 않음(숫자 숨김)</p>';
      } else {
        ownLine = '<p class="bt-own">이 종목 자체 표본: +20일 승률 <strong>' + o.win + '%</strong> · 평균 ' + fmtPct(o.avg) + ' · 평균 MDD ' + o.mdd_avg + '% (N=' + o.n +
          (o.ci95 ? ', CI ' + o.ci95[0] + '~' + o.ci95[1] + '%' : '') + ') <span class="bt-badge ' + o.badge + '">' + (BADGE_NAME[o.badge] || '') + '</span></p>';
      }
    } else {
      ownLine = '<p class="bt-own">이 종목 자체 표본: 0회 — 같은 등급 표본이 없습니다</p>';
    }

    const levNote = s.type === 'leverage' ? '<p>' + esc(bt.notes.leverage) + '</p>' : '';
    const tierNote = (v.grade === 'WATCH' && !v.knife)
      ? '<p><strong>참고:</strong> 관망 등급은 신호가 없는 일반 구간의 기준 통계입니다(매수 우위 근거 아님).</p>' : '';
    return '<div class="card" id="btCard">' +
      '<div class="card-hd"><h2 class="card-title">10년 백테스트 승률 · ' + esc(v.gradeLabel) + '</h2><span class="card-meta">기준일 ' + esc(bt.as_of) + '</span></div>' +
      '<p class="card-meta">' + esc(pool.name) + ' · 에피소드(10거래일 쿨다운) · ' + esc(bt.window) + '</p>' +
      hHtml + baseLine + oosLine + ownLine +
      '<div class="bt-notes">' + tierNote + levNote +
        '<p>' + esc(bt.notes.bias) + '</p>' +
        '<p>' + esc(bt.notes.insample) + '</p>' +
        '<p>' + esc(bt.notes.badge) + ' ' + esc(bt.notes.disclaimer) + '</p>' +
      '</div>' +
    '</div>';
  }

  function trendCardHtml(s) {
    const ind = s.indicators, cur = s.currency, lv = s.levels;
    const has200 = ind.ma200 != null;
    const ma200Txt = has200 ? fmtPrice(ind.ma200, cur) : '계산 전';
    const ma200Sub = has200
      ? '이격도 ' + fmtPct(ind.ext200) + ' · ' + (ind.above200 ? '종가 > 200일선 (상회)' : '종가 < 200일선 (하회)')
      : '상장 ' + s.historyBars + '봉 — 200일선 미형성';
    const slopeTxt = ind.ma200Slope == null ? '—' : fmtPct(ind.ma200Slope);
    const slopeSub = ind.ma200Slope == null ? '200일선 계산 전'
      : (ind.ma200Slope > 0 ? '20일 전 대비 상승' : (ind.ma200Slope < 0 ? '20일 전 대비 하락' : '평탄'));
    const crossTxt = !has200 ? '—' : (ind.deathCross ? '데드크로스' : '골든 (MA50 ≥ MA200)');
    const crossSub = has200 ? 'MA50 ' + fmtPrice(ind.ma50, cur) + ' · MA200 ' + fmtPrice(ind.ma200, cur) : '계산 전';
    const ddTxt = ind.dd52 == null ? '—' : Number(ind.dd52).toFixed(1) + '%';
    const ddSub = '52주 고점 ' + fmtPrice(ind.hi52, cur);
    const atrTxt = fmtPrice(ind.atr, cur) + ' (' + ind.atrPct + '%)';
    const chTxt = fmtPrice(lv.chand, cur);
    const chSub = '22일 고점 − 3×ATR · 현재 대비 ' + fmtPct(lv.chand_pct);
    const sizeTxt = ind.sizeFor1pctRisk == null ? '—' : ind.sizeFor1pctRisk + '%';
    const sizeSub = '2×ATR = ' + fmtPrice(ind.riskUnit2ATR, cur) + ' · 자산 1% 손실 기준 비중';
    const wkSub = lv.wk_ma20 ? '주봉 20주선 ' + fmtPrice(lv.wk_ma20, cur) + ' · 기울기 ' + fmtPct(lv.wk_slope) : '주봉 데이터 부족';
    if (s.type === 'cash') {
      return '<div class="card trend-card">' +
        '<div class="card-hd"><h2 class="card-title">추세 · 변동성 (ATR 동적 손절)</h2><span class="card-meta">현금성 자산</span></div>' +
        '<p class="card-meta">현금성 파킹 자산은 추세·손절 판정 대상이 아닙니다. 단기 국채 ETF라 변동성이 매우 낮습니다(ATR ' + ind.atrPct + '%).</p>' +
        '</div>';
    }
    return '<div class="card trend-card">' +
      '<div class="card-hd"><h2 class="card-title">추세 · 변동성 (ATR 동적 손절)</h2><span class="card-meta">200일선 · 52주 · ATR(14)</span></div>' +
      '<div class="grid-2">' +
        '<div class="tile kpi"><p class="k-lbl">200일선</p><p class="k-val">' + ma200Txt + '</p><p class="k-sub">' + esc(ma200Sub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">200일선 기울기(20일)</p><p class="k-val ' + (ind.ma200Slope > 0 ? 'buy-c' : (ind.ma200Slope < 0 ? 'sell-c' : '')) + '">' + slopeTxt + '</p><p class="k-sub">' + esc(slopeSub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">50일선 vs 200일선</p><p class="k-val ' + (!has200 ? '' : (ind.deathCross ? 'sell-c' : 'buy-c')) + '">' + esc(crossTxt) + '</p><p class="k-sub">' + esc(crossSub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">52주 고점 대비 낙폭</p><p class="k-val ' + (ind.dd52 < -20 ? 'sell-c' : (ind.dd52 < -10 ? 'warn-c' : '')) + '">' + ddTxt + '</p><p class="k-sub">' + esc(ddSub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">ATR(14)</p><p class="k-val">' + atrTxt + '</p><p class="k-sub">일간 변동폭 · 변동성 정규화 기준</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">ATR 동적 손절 (Chandelier)</p><p class="k-val sell-c">' + chTxt + '</p><p class="k-sub">' + esc(chSub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">1% 리스크 기준 비중</p><p class="k-val">' + sizeTxt + '</p><p class="k-sub">' + esc(sizeSub) + '</p></div>' +
        '<div class="tile kpi"><p class="k-lbl">주봉 20주선</p><p class="k-val ' + (lv.wk_below ? 'sell-c' : 'buy-c') + '">' + (lv.wk_ma20 ? fmtPrice(lv.wk_ma20, cur) : '—') + '</p><p class="k-sub">' + esc(wkSub) + ' · ' + (lv.wk_below ? '하회' : '상회') + '</p></div>' +
      '</div>' +
    '</div>';
  }

  function renderSummary() {
    const el = $('panel-summary');
    const s = curStock();
    if (!s) return;
    const v = s.verdict, q = s.quote, lv = s.levels, cur = s.currency, c = s.conditions;
    const d = SNAP.macro.defense;
    const escSt = d.escape_stage, recSt = d.recovery_stage;
    const fav = isFav(s.symbol);
    const chgCls = chgClass(q.chg);
    const recLabel = recSt >= 3 ? '완료' : (recSt >= 2 ? '진행' : '미회복');
    const gv = GRADE_VIEW[v.grade] || GRADE_VIEW.WATCH;
    const gi = s.gradeInfo || {};
    const isCash = s.type === 'cash';
    const isLev = s.type === 'leverage';

    const ohlc = [
      ['시가', fmtPrice(q.open, cur)],
      ['고가', fmtPrice(q.high, cur)],
      ['저가', fmtPrice(q.low, cur)],
      ['거래량', Number(q.volume || 0).toLocaleString('ko-KR')],
    ].map(([l, val]) => '<div class="kpi"><p class="k-lbl">' + l + '</p><p class="k-val">' + val + '</p></div>').join('');

    const wk = lv.wk_ma20
      ? '<div class="callout ' + (lv.wk_below ? 'sell-tone' : 'buy-tone') + '">' +
          '<strong>주봉 20주선 ' + (lv.wk_below ? '하회 · 추세매수 금지' : '상회 · 중기 추세 양호') + '</strong>' +
          '<span>20주선 ' + fmtPrice(lv.wk_ma20, cur) + ' · 기울기 ' + fmtPct(lv.wk_slope) + '</span>' +
        '</div>'
      : '';

    const sigHtml = (s.recent_signals && s.recent_signals.length)
      ? '<div class="sig-list">' + signalRows(s.recent_signals, cur, 8) + '</div>'
      : '<p class="card-meta">최근 260봉 내 매수(4/4)·차익 경계(매도 3/4 이상) 신호가 없었습니다.</p>';

    let gatesHtml = '';
    if (isCash) {
      gatesHtml = '<span class="gate off">현금성 파킹 — 등급 판정 제외</span>';
    } else {
      const vixTxt = gi.vix == null ? '—' : gi.vix;
      const tsTxt = gi.ts == null ? '—' : gi.ts;
      const trendTxt = ind200Missing(s)
        ? '추세 게이트 ✗ 200일선 계산 전 (상장 ' + s.historyBars + '봉)'
        : '추세 게이트 ' + (v.gateA ? '✓' : '✗') + ' 종가 ' + (v.gateA ? '>' : '<') + ' 200일선 (' + fmtPct(s.indicators.ext200) + ' 이격)';
      gatesHtml += '<span class="gate ' + (v.gateA ? 'on' : 'off') + '">' + esc(trendTxt) + '</span>';
      gatesHtml += '<span class="gate ' + (v.gateB ? 'on' : 'off') + '">공포 게이트 ' + (v.gateB ? '✓' : '✗') + ' VIX ' + esc(vixTxt) + ' · VIX/VIX3M ' + esc(tsTxt) + ' (기준 VIX≥30 또는 >1.0)</span>';
      if (v.knife) gatesHtml += '<span class="gate warn">⚠ 떨어지는 칼날 — 과매도 4/4이지만 추세·공포 게이트 미충족</span>';
      if (v.grade === 'TRIM') gatesHtml += '<span class="gate warn">🟠 전량 매도 아님 — 추격 매수 금지 · 일부 익절 · 손절선 상향</span>';
    }

    const toneCls = v.tone === 'buy' ? 'buy-tone' : (v.tone === 'sell' ? 'sell-tone' : (v.tone === 'trim' ? 'trim-tone' : ''));
    const kpiHtml = isCash
      ? '<div class="callout"><strong>현금 파킹 용도</strong><span>SGOV 같은 0~3개월 국채 ETF는 매수·매도 타이밍 대상이 아닙니다. 현금 대기 자금을 두는 용도로만 보세요.</span></div>'
      : '<div class="grid-4">' +
          '<div class="kpi"><p class="k-lbl">1차 진입가 (지지)</p><p class="k-val buy-c">' + fmtPrice(lv.buy1, cur) + '</p><p class="k-sub">' + fmtPct(lv.buy1_pct) + '</p></div>' +
          '<div class="kpi"><p class="k-lbl">ATR 동적 손절선</p><p class="k-val sell-c">' + fmtPrice(lv.stop, cur) + '</p><p class="k-sub">현재 대비 ' + fmtPct(lv.stop_pct) + '</p></div>' +
          '<div class="kpi"><p class="k-lbl">1차 목표가</p><p class="k-val warn-c">' + fmtPrice(lv.tp1, cur) + '</p><p class="k-sub">손익비 ' + (lv.rr_entry == null ? '—' : '1:' + lv.rr_entry) + '</p></div>' +
          '<div class="kpi"><p class="k-lbl">권장 비중</p><p class="k-val">' + esc(v.weight) + '</p><p class="k-sub">ATR ' + v.atr_pct + '%</p></div>' +
        '</div>' +
        '<div class="callout ' + toneCls + '"><strong>' + esc(v.banner_title) + '</strong><span>' + esc(v.banner_body) + '</span></div>';

    const typeWarn = (isLev
      ? '<div class="callout warn-tone"><strong>레버리지 ETF 주의 — 음의 복리 / 변동성 감쇠</strong><span>일간 변동성이 2~3배라 같은 손절폭이 반나절치 변동입니다. 장기 보유 시 변동성 감쇠로 기대수익이 훼손될 수 있어, 백테스트 통계도 레버리지 전용 표본으로 분리해 보여 드립니다.</span></div>'
      : '');

    const condHtml = isCash
      ? '<p class="card-meta">현금성 파킹 자산은 매수·매도 조건 판정에서 제외했습니다.</p>'
      : '<p class="cond-hd">매수 4조건 <strong class="buy-c">' + v.buy_cnt + '/4</strong>' +
          (v.buy_cnt === 4 ? ' <span class="pill pill-sm g-' + esc(v.grade) + '">' + (v.grade === 'S' ? 'S 강력매수' : '칼날 4/4') + '</span>' : '') + '</p>' +
        '<div class="grid-2">' + c.buy.map((x) => condTile(x, 'buy')).join('') + '</div>' +
        '<p class="cond-hd gap-top">매도 4조건 <strong class="' + (v.sell_cnt >= 3 ? 'sell-c' : '') + '">' + v.sell_cnt + '/4</strong>' +
          (v.sell_cnt >= 3 ? ' <span class="pill pill-sm g-TRIM">차익 경계</span>' : '') + '</p>' +
        '<div class="grid-2">' + c.sell.map((x) => condTile(x, 'sell')).join('') + '</div>' +
        '<p class="card-meta note">' + esc(c.note) + '</p>' +
        wk;

    el.innerHTML =
      '<div class="card verdict-card">' +
        '<div class="verdict-top">' +
          '<div class="verdict-left">' +
            '<p class="eyebrow">3초 판단 · ' + esc(s.name) + ' (' + esc(s.symbol) + ')</p>' +
            '<div class="grade-row">' +
              '<span class="grade-pill ' + 'g-' + esc(v.grade) + '">' + esc(gv.emoji + ' ' + gv.name) + '</span>' +
              '<span class="type-pill ' + esc(s.type) + '">' + esc(s.typeLabel) + '</span>' +
              (isLev ? '<span class="type-pill leverage">⚠ 변동성 감쇠 주의</span>' : '') +
              (isCash ? '<span class="type-pill cash">매수·매도 타이밍 제외</span>' : '') +
            '</div>' +
            '<p class="v-action ' + esc(v.tone) + '">' + esc(v.action) + '</p>' +
            '<p class="v-detail">' + esc(v.gradeReason || '') + '</p>' +
          '</div>' +
          '<div class="score-box">' +
            '<p class="score-big">' + v.score + '<span>/100</span></p>' +
            '<p class="card-meta">' + esc(v.score_sub) + '</p>' +
          '</div>' +
        '</div>' +
        '<div class="gate-row">' + gatesHtml + '</div>' +
        kpiHtml +
        typeWarn +
      '</div>' +

      btCardHtml(s) +

      '<div class="card">' +
        '<div class="quote-hd">' +
          '<div class="quote-name"><span class="q-name">' + esc(s.name) + '</span><span class="q-sym">' + esc(s.symbol) + '</span></div>' +
          '<button type="button" class="fav-btn' + (fav ? ' on' : '') + '" id="favBtn" aria-pressed="' + fav + '">' +
            '<svg class="glyph" aria-hidden="true"><use href="#glyph-star"></use></svg><span>' + (fav ? '관심종목' : '관심 추가') + '</span>' +
          '</button>' +
        '</div>' +
        '<p class="card-meta">' + esc(s.exchange || 'US') + ' · ' + esc(s.typeLabel) + ' · 기준 ' + esc(q.as_of) + '</p>' +
        '<div class="price-row">' +
          '<span class="q-price ' + chgCls + '">' + fmtPrice(q.price, cur) + '</span>' +
          '<span class="q-chg ' + chgCls + '">' + arrowOf(q.chg) + ' ' + fmtSignedAbs(q.chg, cur) + ' (' + fmtPct(q.chg_pct, 2) + ')</span>' +
          '<span class="card-meta">전일 ' + fmtPrice(q.prev, cur) + '</span>' +
        '</div>' +
        '<div class="grid-4 ohlc">' + ohlc + '</div>' +
      '</div>' +

      trendCardHtml(s) +

      '<div class="desk-2">' +
      '<div class="card">' +
        (isCash
          ? '<div class="card-hd"><h2 class="card-title">가격 참고</h2><span class="card-meta">타이밍 제외</span></div>' +
            '<p class="card-meta">현금성 파킹 자산은 진입가·손절·목표가 계산 대상이 아닙니다. 현재가 ' + fmtPrice(q.price, cur) +
            ' · ATR ' + v.atr_pct + '% · 52주 고점 대비 ' + (s.indicators.dd52 == null ? '—' : Number(s.indicators.dd52).toFixed(1) + '%') + '</p>'
          : '<div class="card-hd"><h2 class="card-title">가격 레벨 (ATR 동적 손절)</h2>' +
            '<span class="card-meta">손익비 ' + (lv.rr_entry == null ? '—' : '1:' + lv.rr_entry) + ' · 현재 진입 시 ' + (lv.rr_now == null ? '—' : '1:' + lv.rr_now) + '</span></div>' +
            '<div class="grid-2">' +
              '<div class="tile kpi"><p class="k-lbl">상단 돌파 · 홀딩</p><p class="k-val">' + fmtPrice(lv.tp2, cur) + '</p><p class="k-sub">현재 대비 ' + fmtPct(lv.tp2_now_pct) + '</p></div>' +
              '<div class="tile kpi"><p class="k-lbl">1차 분할 익절</p><p class="k-val warn-c">' + fmtPrice(lv.tp1, cur) + '</p><p class="k-sub">1차 매수 대비 ' + fmtPct(lv.tp1_pct) + '</p></div>' +
              '<div class="tile kpi"><p class="k-lbl">1차 지지 (볼린저 하단)</p><p class="k-val buy-c">' + fmtPrice(lv.buy1, cur) + '</p><p class="k-sub">2차 분할 참고 ' + fmtPrice(lv.buy2, cur) + ' (고정 −10%)</p></div>' +
              '<div class="tile kpi"><p class="k-lbl">ATR 동적 손절 (Chandelier)</p><p class="k-val sell-c">' + fmtPrice(lv.stop, cur) + '</p><p class="k-sub">22일 고점 − 3×ATR · 현재 대비 ' + fmtPct(lv.stop_pct) + '</p></div>' +
            '</div>' +
            '<p class="card-meta note">고정 −10% 손절 대신 ATR(14) 기반 동적 손절선을 씁니다. ATR이 큰 종목(레버리지·고변동)은 손절선이 자동으로 넓어집니다.</p>'
        ) +
      '</div>' +

      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">매수 · 매도 기준</h2><span class="card-meta">' + esc(c.mode) + '</span></div>' +
        condHtml +
      '</div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">최근 타점 신호</h2><span class="card-meta">최근 260봉</span></div>' +
        sigHtml +
      '</div>';

    const favBtn = $('favBtn');
    if (favBtn) {
      favBtn.addEventListener('click', () => {
        const next = !isFav(s.symbol);
        setFav(s.symbol, next);
        renderChips();
        renderSummary();
      });
    }
  }

  function ind200Missing(s) {
    return s.indicators && s.indicators.ma200 == null;
  }

  // ---------------------------------------------------------------------
  // 2) 차트 탭
  // ---------------------------------------------------------------------
  function chartView() {
    const s = curStock();
    const bars = s.chart.bars;
    const n = bars.length;
    const size = Math.max(1, Math.min(state.chart.size || 120, n));
    let end = state.chart.end == null ? n - 1 : state.chart.end;
    end = Math.max(size - 1, Math.min(n - 1, end));
    const start = Math.max(0, end - size + 1);
    return { bars, n, size, start, end };
  }

  function updateRangeButtons() {
    const { n, size } = chartView();
    document.querySelectorAll('#rangeSeg [data-size]').forEach((b) => {
      const v = Math.min(Number(b.dataset.size), n);
      b.setAttribute('aria-pressed', String(v === size && (Number(b.dataset.size) === size || Number(b.dataset.size) > n && size === n)));
    });
    document.querySelectorAll('#overlayChips [data-ov]').forEach((b) => {
      b.setAttribute('aria-pressed', String(!!state.chart.overlays[b.dataset.ov]));
    });
  }

  function panTo(newEnd) {
    const { n, size } = chartView();
    const minEnd = size - 1;
    state.chart.end = Math.max(minEnd, Math.min(n - 1, Math.round(newEnd)));
    drawCharts();
  }

  function setChartSize(size) {
    const { n } = chartView();
    state.chart.size = Math.max(1, Math.min(size, n));
    drawCharts();
  }

  function prepCanvas(cv, height) {
    const rect = cv.getBoundingClientRect();
    const w = Math.max(220, Math.round(rect.width || (cv.parentElement ? cv.parentElement.clientWidth : 320)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    cv.style.height = height + 'px';
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(height * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    return { ctx, w, h: height };
  }

  function drawCharts() {
    const s = curStock();
    if (!s) return;
    const { bars, n, size, start, end } = chartView();
    const view = bars.slice(start, end + 1);
    const cur = s.currency;
    const lv = s.levels;
    const ov = state.chart.overlays;
    const C = {
      text: cssVar('--text'), quiet: cssVar('--quiet'), fill: cssVar('--fill'), card: cssVar('--card'),
      rise: cssVar('--rise'), fall: cssVar('--fall'), buy: cssVar('--buy'), sell: cssVar('--sell'),
      warn: cssVar('--warn'), ma5: cssVar('--ma5'), ma20: cssVar('--ma20'), ma60: cssVar('--ma60'),
      ma100: cssVar('--ma100'), ma200: cssVar('--ma200'), bb: cssVar('--bb'),
      gS: cssVar('--g-s'), gTrim: cssVar('--g-trim'),
    };

    // ---- 가격 캔버스 ----
    const pc = $('priceCanvas');
    const PH = window.innerWidth < 420 ? 320 : 380;
    const { ctx, w, h } = prepCanvas(pc, PH);
    const plotW = w - PAD.l - PAD.r;
    const plotH = h - PAD.t - PAD.b;
    const step = plotW / view.length;
    const xOf = (i) => PAD.l + (i - start + 0.5) * step;

    let lo = Infinity, hi = -Infinity;
    view.forEach((b) => { if (b.l < lo) lo = b.l; if (b.h > hi) hi = b.h; });
    const extend = (v) => { if (v != null && isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
    if (ov.bb) view.forEach((b) => { extend(b.bbu); extend(b.bbl); });
    if (ov.ma) view.forEach((b) => { extend(b.ma5); extend(b.ma20); extend(b.ma60); extend(b.ma100); extend(b.ma200); });
    if (ov.lvl) [lv.tp2, lv.tp1, lv.buy1, lv.buy2, lv.stop].forEach(extend);
    if (!isFinite(lo) || !isFinite(hi) || hi <= lo) { lo = (lo || 0) * 0.98; hi = (hi || 1) * 1.02; }
    const span0 = hi - lo;
    lo -= span0 * 0.05; hi += span0 * 0.05;
    const yOf = (v) => PAD.t + (hi - v) / (hi - lo) * plotH;

    // 기준선 라벨 배치를 먼저 계산(서로 겹치지 않게 + 격자 가격 라벨과도 겹치지 않게)
    let lvlPlaced = [];
    if (ov.lvl) {
      const lines = [
        { v: lv.stop, label: 'ATR손절', color: C.sell, dash: [5, 4] },
        { v: lv.buy2, label: '2차', color: C.buy, dash: [2, 4] },
        { v: lv.buy1, label: '지지', color: C.buy, dash: [5, 4] },
        { v: lv.tp1, label: '익절', color: C.warn, dash: [5, 4] },
        { v: lv.tp2, label: '돌파', color: C.warn, dash: [2, 4] },
      ];
      lines.forEach((ln) => {
        if (ln.v == null) return;
        const y = yOf(ln.v);
        if (y < PAD.t - 1 || y > PAD.t + plotH + 1) return;
        lvlPlaced.push({ ln, y, ly: y });
      });
      lvlPlaced.sort((a, b) => a.y - b.y);
      const minY = PAD.t + 7, maxY = PAD.t + plotH - 7, gap = 14;
      let ly = minY;
      lvlPlaced.forEach((it) => { it.ly = Math.max(it.y, ly); ly = it.ly + gap; });
      if (lvlPlaced.length && lvlPlaced[lvlPlaced.length - 1].ly > maxY) {
        const shift = lvlPlaced[lvlPlaced.length - 1].ly - maxY;
        lvlPlaced.forEach((it) => { it.ly -= shift; });
        let top = minY;
        lvlPlaced.forEach((it) => { it.ly = Math.max(it.ly, top); top = it.ly + gap; });
      }
    }

    // 가로 격자 + 가격 라벨 (기준선 라벨과 겹치는 눈금은 생략)
    ctx.font = '10.5px Pretendard, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let g = 0; g <= 4; g++) {
      const v = lo + (hi - lo) * (g / 4);
      const y = yOf(v);
      ctx.strokeStyle = C.quiet; ctx.globalAlpha = 0.16; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(w - PAD.r, y); ctx.stroke();
      if (!lvlPlaced.some((it) => Math.abs(it.ly - y) < 9)) {
        ctx.globalAlpha = 0.9; ctx.fillStyle = C.quiet;
        ctx.fillText(fmtAxis(v, cur), w - PAD.r + 5, y);
      }
    }
    ctx.globalAlpha = 1;

    const plotSeries = (key, color, width, alpha, dash) => {
      ctx.beginPath(); let on = false;
      view.forEach((b, i) => {
        const v = b[key];
        if (v == null) { on = false; return; }
        const x = xOf(start + i), y = yOf(v);
        if (!on) { ctx.moveTo(x, y); on = true; } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha == null ? 1 : alpha;
      ctx.setLineDash(dash || []);
      ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    };

    // 볼린저 밴드
    if (ov.bb) {
      let started = false;
      ctx.beginPath();
      view.forEach((b, i) => {
        if (b.bbu == null) return;
        const x = xOf(start + i), y = yOf(b.bbu);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      for (let i = view.length - 1; i >= 0; i--) {
        const b = view[i];
        if (b.bbl == null) continue;
        ctx.lineTo(xOf(start + i), yOf(b.bbl));
      }
      ctx.closePath();
      ctx.fillStyle = C.bb; ctx.globalAlpha = 0.09; ctx.fill();
      ctx.globalAlpha = 0.45; ctx.strokeStyle = C.bb; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      plotSeries('bbu', C.bb, 1, 0.5, [2, 3]);
      plotSeries('bbl', C.bb, 1, 0.5, [2, 3]);
    }

    // 캔들
    const cw = Math.max(1.5, Math.min(11, step * 0.62));
    view.forEach((b, i) => {
      const x = xOf(start + i);
      const up = b.c >= b.o;
      const col = up ? C.rise : C.fall;
      ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, Math.min(1.4, cw * 0.22));
      ctx.beginPath(); ctx.moveTo(x, yOf(b.h)); ctx.lineTo(x, yOf(b.l)); ctx.stroke();
      const yo = yOf(b.o), yc = yOf(b.c);
      ctx.fillStyle = col;
      ctx.fillRect(x - cw / 2, Math.min(yo, yc), cw, Math.max(1, Math.abs(yc - yo)));
    });

    // 이동평균선
    if (ov.ma) {
      plotSeries('ma5', C.ma5, 1.3);
      plotSeries('ma20', C.ma20, 1.5);
      plotSeries('ma60', C.ma60, 1.5);
      plotSeries('ma100', C.ma100, 1.6);
      plotSeries('ma200', C.ma200, 1.9);
    }

    // 기준선 (지지/익절/ATR 손절)
    if (ov.lvl) {
      lvlPlaced.forEach((it) => {
        const ln = it.ln;
        ctx.strokeStyle = ln.color; ctx.globalAlpha = 0.6; ctx.lineWidth = 1;
        ctx.setLineDash(ln.dash);
        ctx.beginPath(); ctx.moveTo(PAD.l, it.y); ctx.lineTo(w - PAD.r, it.y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.55;
        ctx.beginPath(); ctx.moveTo(w - PAD.r, it.y); ctx.lineTo(w - PAD.r + 3, it.ly); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillStyle = ln.color;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(ln.label + ' ' + fmtAxis(ln.v, cur), w - PAD.r + 4, it.ly);
      });
    }

    // 매수/매도 타점 신호 (등급 색: S 보라 · 칼날 주황 · 차익 경계 주황)
    if (ov.sig && s.chart.signals) {
      s.chart.signals.forEach((sg) => {
        if (sg.idx < start || sg.idx > end) return;
        const b = bars[sg.idx];
        const x = xOf(sg.idx);
        const isBuy = sg.type === 'BUY';
        const y = isBuy ? Math.min(yOf(b.l) + 9, PAD.t + plotH - 4) : Math.max(yOf(b.h) - 9, PAD.t + 4);
        ctx.beginPath();
        if (isBuy) { ctx.moveTo(x, y - 5); ctx.lineTo(x - 4.5, y + 3.5); ctx.lineTo(x + 4.5, y + 3.5); }
        else { ctx.moveTo(x, y + 5); ctx.lineTo(x - 4.5, y - 3.5); ctx.lineTo(x + 4.5, y - 3.5); }
        ctx.closePath();
        ctx.fillStyle = isBuy ? (sg.grade === 'S' ? C.gS : C.warn) : C.gTrim;
        ctx.fill();
      });
    }

    // 현재가 점선
    const last = view[view.length - 1];
    ctx.strokeStyle = C.quiet; ctx.globalAlpha = 0.35; ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PAD.l, yOf(last.c)); ctx.lineTo(w - PAD.r, yOf(last.c)); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    // 날짜 라벨
    ctx.fillStyle = C.quiet; ctx.globalAlpha = 0.95; ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left'; ctx.fillText(view[0].t, PAD.l, h - 4);
    ctx.textAlign = 'center'; ctx.fillText(view[Math.floor(view.length / 2)].t, PAD.l + plotW / 2, h - 4);
    ctx.textAlign = 'right'; ctx.fillText(view[view.length - 1].t, w - PAD.r, h - 4);
    ctx.globalAlpha = 1;

    // 크로스헤어
    if (state.chart.hover != null && state.chart.hover >= start && state.chart.hover <= end) {
      const hx = xOf(state.chart.hover);
      ctx.strokeStyle = C.text; ctx.globalAlpha = 0.5; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(hx, PAD.t); ctx.lineTo(hx, PAD.t + plotH); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      const hb = bars[state.chart.hover];
      ctx.beginPath(); ctx.arc(hx, yOf(hb.c), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = C.card; ctx.fill();
      ctx.strokeStyle = C.text; ctx.lineWidth = 1.5; ctx.stroke();
    }

    // ---- RSI 캔버스 ----
    const rc = $('rsiCanvas');
    const RH = 88;
    const r = prepCanvas(rc, RH);
    const rctx = r.ctx, rw = r.w, rh = r.h;
    const rPlotW = rw - RSI_PAD.l - RSI_PAD.r;
    const rPlotH = rh - RSI_PAD.t - RSI_PAD.b;
    const rStep = rPlotW / view.length;
    const rxOf = (i) => RSI_PAD.l + (i - start + 0.5) * rStep;
    const ryOf = (v) => RSI_PAD.t + (100 - v) / 100 * rPlotH;

    rctx.fillStyle = C.fill; rctx.globalAlpha = 0.85;
    rctx.fillRect(RSI_PAD.l, ryOf(70), rPlotW, ryOf(30) - ryOf(70));
    rctx.globalAlpha = 1;

    rctx.font = '10.5px Pretendard, system-ui, sans-serif';
    [30, 50, 70].forEach((g) => {
      const y = ryOf(g);
      rctx.strokeStyle = C.quiet; rctx.globalAlpha = g === 50 ? 0.18 : 0.4; rctx.lineWidth = 1;
      rctx.setLineDash(g === 50 ? [] : [4, 3]);
      rctx.beginPath(); rctx.moveTo(RSI_PAD.l, y); rctx.lineTo(rw - RSI_PAD.r, y); rctx.stroke();
      rctx.setLineDash([]); rctx.globalAlpha = 0.9; rctx.fillStyle = C.quiet;
      rctx.textAlign = 'left'; rctx.textBaseline = 'middle';
      rctx.fillText(String(g), rw - RSI_PAD.r + 5, y);
    });
    rctx.globalAlpha = 0.9; rctx.fillStyle = C.quiet; rctx.textAlign = 'left'; rctx.textBaseline = 'top';
    rctx.fillText('RSI(14)', RSI_PAD.l + 2, 1);

    rctx.beginPath(); let rOn = false;
    view.forEach((b, i) => {
      if (b.rsi == null) { rOn = false; return; }
      const x = rxOf(start + i), y = ryOf(b.rsi);
      if (!rOn) { rctx.moveTo(x, y); rOn = true; } else rctx.lineTo(x, y);
    });
    rctx.strokeStyle = C.ma100; rctx.lineWidth = 1.6; rctx.globalAlpha = 1; rctx.stroke();
    const lastRsiBar = [...view].reverse().find((b) => b.rsi != null);
    if (lastRsiBar) {
      const li = bars.indexOf(lastRsiBar);
      rctx.beginPath(); rctx.arc(rxOf(li), ryOf(lastRsiBar.rsi), 3, 0, Math.PI * 2);
      rctx.fillStyle = C.ma100; rctx.fill();
    }
    if (state.chart.hover != null && state.chart.hover >= start && state.chart.hover <= end) {
      const hx = rxOf(state.chart.hover);
      rctx.strokeStyle = C.text; rctx.globalAlpha = 0.5; rctx.lineWidth = 1; rctx.setLineDash([3, 3]);
      rctx.beginPath(); rctx.moveTo(hx, RSI_PAD.t); rctx.lineTo(hx, RSI_PAD.t + rPlotH); rctx.stroke();
      rctx.setLineDash([]); rctx.globalAlpha = 1;
    }

    // 메타 · 버튼 상태 · 안내 문구
    $('chartMeta').textContent = view[0].t + ' ~ ' + view[view.length - 1].t + ' · ' + view.length + '봉';
    updateRangeButtons();
    const { n: totalN, size: curSize, end: curEnd } = chartView();
    const minEnd = curSize - 1;
    $('panLeft').disabled = curEnd <= minEnd;
    $('panRight').disabled = curEnd >= totalN - 1;
    updateChartInfo();
  }

  function updateChartInfo() {
    const s = curStock();
    if (!s) return;
    const { bars, start, end } = chartView();
    const idx = (state.chart.hover != null && state.chart.hover >= start && state.chart.hover <= end) ? state.chart.hover : end;
    const b = bars[idx];
    if (!b) { $('chartInfo').textContent = ''; return; }
    const cur = s.currency;
    let txt = b.t + ' · 시 ' + fmtPrice(b.o, cur) + ' 고 ' + fmtPrice(b.h, cur) + ' 저 ' + fmtPrice(b.l, cur) + ' 종 ' + fmtPrice(b.c, cur) + ' · RSI ' + (b.rsi == null ? '—' : b.rsi);
    if (b.ma200 != null) txt += ' · MA200 ' + fmtPrice(b.ma200, cur);
    const sigs = (s.chart.signals || []).filter((x) => x.idx === idx);
    if (sigs.length) txt += ' · 신호 ' + sigs.map((x) => x.tag + '(' + x.strength + ')').join(', ');
    $('chartInfo').textContent = txt;
  }

  function renderChartTab() {
    const s = curStock();
    if (!s) return;
    updateRangeButtons();
    const box = $('chartSignals');
    const cur = s.currency;
    if (s.recent_signals && s.recent_signals.length) {
      box.innerHTML = '<div class="sig-list">' + signalRows(s.recent_signals, cur, 12) + '</div>';
    } else {
      box.innerHTML = '<p class="card-meta">최근 260봉 내 매수(4/4)·차익 경계(매도 3/4 이상) 신호가 없었습니다.</p>';
    }
    $('chartSigMeta').textContent = '최근 ' + s.chart.bars.length + '봉';
    drawCharts();
  }

  function bindChart() {
    $('rangeSeg').querySelectorAll('button[data-size]').forEach((b) => {
      b.addEventListener('click', () => setChartSize(Number(b.dataset.size)));
    });
    $('overlayChips').querySelectorAll('button[data-ov]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.ov;
        state.chart.overlays[k] = !state.chart.overlays[k];
        drawCharts();
      });
    });
    $('panLeft').addEventListener('click', () => {
      const v = chartView();
      panTo((state.chart.end == null ? v.n - 1 : state.chart.end) - Math.max(1, Math.round(v.size / 2)));
    });
    $('panRight').addEventListener('click', () => {
      const v = chartView();
      panTo((state.chart.end == null ? v.n - 1 : state.chart.end) + Math.max(1, Math.round(v.size / 2)));
    });
    $('zoomIn').addEventListener('click', () => {
      const v = chartView();
      const smaller = ZOOM_SIZES.filter((z) => z < v.size).pop();
      setChartSize(smaller || ZOOM_SIZES[0]);
    });
    $('zoomOut').addEventListener('click', () => {
      const v = chartView();
      const larger = ZOOM_SIZES.find((z) => z > v.size);
      setChartSize(larger || ZOOM_SIZES[ZOOM_SIZES.length - 1]);
    });

    const cv = $('priceCanvas');
    const xToIndex = (clientX) => {
      const rect = cv.getBoundingClientRect();
      const v = chartView();
      const step = (rect.width - PAD.l - PAD.r) / Math.max(1, v.end - v.start + 1);
      const i = v.start + Math.floor((clientX - rect.left - PAD.l) / step);
      return Math.max(v.start, Math.min(v.end, i));
    };
    cv.addEventListener('pointerdown', (e) => {
      const rect = cv.getBoundingClientRect();
      const v = chartView();
      dragState = {
        pointerId: e.pointerId,
        x: e.clientX,
        end: v.end,
        stepPx: Math.max(2, (rect.width - PAD.l - PAD.r) / Math.max(1, v.end - v.start + 1)),
        moved: false,
      };
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    cv.addEventListener('pointermove', (e) => {
      if (dragState && e.pointerId === dragState.pointerId) {
        const dx = e.clientX - dragState.x;
        if (Math.abs(dx) > 6) {
          dragState.moved = true;
          panTo(dragState.end - Math.round(dx / dragState.stepPx));
        }
      } else if (e.pointerType === 'mouse') {
        const idx = xToIndex(e.clientX);
        if (idx !== state.chart.hover) { state.chart.hover = idx; drawCharts(); }
      }
    });
    cv.addEventListener('pointerup', (e) => {
      if (dragState && !dragState.moved) {
        state.chart.hover = xToIndex(e.clientX);
        drawCharts();
      }
      dragState = null;
    });
    cv.addEventListener('pointercancel', () => { dragState = null; });
    cv.addEventListener('pointerleave', () => {
      if (!dragState && state.chart.hover != null) { state.chart.hover = null; drawCharts(); }
    });
    window.addEventListener('resize', () => {
      if (state.tab === 'chart') drawCharts();
    });
  }

  // ---------------------------------------------------------------------
  // 3) 매크로 탭 (거시 레짐 확장 포함)
  // ---------------------------------------------------------------------
  function regimeValueHtml(r) {
    if (r.value_axis === 'ratio') {
      return '<p class="regime-val">' + Number(r.value).toFixed(2) + '<small>VIX/VIX3M</small></p>' +
        '<p class="regime-sub">VIX ' + r.vix + ' / VIX3M ' + r.vix3m + (r.vix9d != null ? ' / VIX9D ' + r.vix9d : '') + '</p>';
    }
    if (r.value_axis === 'pctp') {
      const sign = r.value > 0 ? '+' : '';
      return '<p class="regime-val">' + sign + Number(r.value).toFixed(2) + '%p</p>' +
        '<p class="regime-sub">10년 ' + r.tnx + '% / 3개월 ' + r.irx + '%</p>';
    }
    if (r.value_axis === 'mom%') {
      return '<p class="regime-val">' + fmtPct(r.value, 2) + '</p>' +
        '<p class="regime-sub">' + (r.key === 'credit' ? 'HYG ' + r.hyg + ' / TLT ' + r.tlt : 'RSP ' + r.rsp + ' / SPY ' + r.spy) + ' · 20일 모멘텀</p>';
    }
    return '<p class="regime-val">' + esc(String(r.value)) + '</p>';
  }

  function regimeCardsHtml(reg) {
    const order = ['vix_term', 'yield_spread', 'credit', 'breadth'];
    return '<div class="regime-grid">' + order.map((k) => {
      const r = reg ? reg[k] : null;
      if (!r || !r.ok) {
        return '<div class="regime-card"><p class="regime-name">' + esc((r && r.name) || k) + '</p>' +
          '<p class="regime-sub">지금은 이 지표를 불러오지 못했습니다. 나머지 지표·카드는 정상 동작합니다.</p></div>';
      }
      const toneCls = r.tone === 'sell' ? 'sell' : (r.tone === 'warn' ? 'warn' : '');
      return '<div class="regime-card">' +
        '<p class="regime-name"><span>' + esc(r.name) + '</span><span class="pill pill-sm ' + toneCls + '">' + esc(r.tag) + '</span></p>' +
        regimeValueHtml(r) +
        '<canvas class="regime-spark" id="regSpark-' + esc(r.key) + '" aria-label="' + esc(r.name) + ' 최근 60거래일 추이"></canvas>' +
        '<p class="regime-desc">' + esc(r.desc) + '</p>' +
        '<p class="regime-ev">' + esc(r.evidence) + '</p>' +
        '</div>';
    }).join('') + '</div>';
  }

  function drawRegimeSpark(cv, hist, colorVar, refVal) {
    if (!cv || !hist || !hist.length) return;
    const { ctx, w, h } = prepCanvas(cv, 46);
    const padL = 2, padR = 2, padT = 4, padB = 4;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    let lo = Infinity, hi = -Infinity;
    hist.forEach((p) => { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; });
    if (refVal != null) { lo = Math.min(lo, refVal); hi = Math.max(hi, refVal); }
    if (!isFinite(lo) || !isFinite(hi)) return;
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    const xOf = (i) => padL + (hist.length <= 1 ? plotW / 2 : (i / (hist.length - 1)) * plotW);
    const yOf = (v) => padT + (hi - v) / (hi - lo) * plotH;
    const col = cssVar(colorVar);
    if (refVal != null) {
      ctx.strokeStyle = cssVar('--quiet'); ctx.globalAlpha = 0.4; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, yOf(refVal)); ctx.lineTo(w - padR, yOf(refVal)); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    hist.forEach((p, i) => { const x = xOf(i), y = yOf(p.v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.lineTo(xOf(hist.length - 1), padT + plotH);
    ctx.lineTo(xOf(0), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = col; ctx.globalAlpha = 0.14; ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    hist.forEach((p, i) => { const x = xOf(i), y = yOf(p.v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    const li = hist.length - 1;
    ctx.beginPath(); ctx.arc(xOf(li), yOf(hist[li].v), 3.2, 0, Math.PI * 2);
    ctx.fillStyle = col; ctx.fill();
  }

  function renderMacro() {
    const el = $('panel-macro');
    const m = SNAP.macro;
    const d = m.defense;
    const reg = m.regime || {};
    const mainIdx = m.indices.filter((x) => x.main);
    let fngKey = state.fngTab;
    if (!m.fng[fngKey]) fngKey = FNG_ORDER.find((k) => m.fng[k]) || Object.keys(m.fng)[0];
    state.fngTab = fngKey;
    const fng = m.fng[fngKey];
    const escSt = d.escape_stage, recSt = d.recovery_stage;

    const idxHtml = mainIdx.map((ix) => {
      const cls = chgClass(ix.chg);
      return '<div class="card idx-card">' +
        '<p class="idx-name">' + esc(ix.name) + ' <span class="pill pill-sm">' + (ix.market === 'KR' ? '국장' : '미장') + '</span></p>' +
        '<p class="idx-price">' + Number(ix.price).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '</p>' +
        '<p class="idx-chg ' + cls + '">' + arrowOf(ix.chg) + ' ' + Number(ix.chg).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' (' + fmtPct(ix.chg_pct, 2) + ')</p>' +
      '</div>';
    }).join('');

    const meter = (count, total, cls) => Array.from({ length: total }, (_, i) => '<span class="' + (i < count ? 'on ' + cls : '') + '"></span>').join('');

    const axesHtml = (fng.axes || []).map((ax) => {
      const fill = ax.score >= 75 ? 'sell' : (ax.score >= 55 ? 'warn' : (ax.score >= 30 ? 'neutral' : 'down'));
      return '<div class="bar-row">' +
        '<div class="bar-hd"><span>' + esc(ax.name) + '</span><strong>' + ax.score + '</strong></div>' +
        '<div class="bar-track"><div class="bar-fill ' + fill + '" style="width:' + Math.max(0, Math.min(100, ax.score)) + '%"></div></div>' +
      '</div>';
    }).join('');

    const fngTabs = FNG_ORDER.filter((k) => m.fng[k]).map((k) => {
      const label = m.fng[k].label || k;
      return '<button type="button" data-fk="' + k + '" aria-pressed="' + (k === fngKey) + '">' + esc(label) + '</button>';
    }).join('');

    el.innerHTML =
      '<div class="grid-2">' + idxHtml + '</div>' +

      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">시장 환경 · 거시 방어 프레임</h2><span class="card-meta">' + esc(m.updated_at) + '</span></div>' +
        '<div class="pill-row" style="margin-top:0">' +
          '<span class="pill ' + (escSt >= 2 ? 'sell' : (escSt === 1 ? 'warn' : 'buy')) + '">' + esc(d.badge) + '</span>' +
          '<span class="pill">' + esc(d.env_label) + ' · 지수환경 ' + d.env_score + '</span>' +
        '</div>' +
        '<div class="grid-2" style="margin-top:12px">' +
          '<div class="tile kpi"><p class="k-lbl">VIX · ' + esc(d.vix.tag) + '</p>' +
            '<p class="k-val">' + d.vix.val + ' <span class="k-sub" style="font-weight:700">' + fmtPct(d.vix.chg, 1) + '</span></p>' +
            '<p class="k-sub">' + esc(d.vix.desc) + '</p></div>' +
          '<div class="tile kpi"><p class="k-lbl">달러인덱스(DXY) · ' + esc(d.dxy.tag) + '</p>' +
            '<p class="k-val">' + d.dxy.val + ' <span class="k-sub" style="font-weight:700">' + fmtPct(d.dxy.chg, 1) + '</span></p>' +
            '<p class="k-sub">' + esc(d.dxy.desc) + '</p></div>' +
          '<div class="tile kpi"><p class="k-lbl">미 10년물 · ' + esc(d.tnx.tag) + '</p>' +
            '<p class="k-val">' + d.tnx.val + '%</p>' +
            '<p class="k-sub">' + esc(d.tnx.desc) + '</p></div>' +
          '<div class="tile kpi"><p class="k-lbl">비트코인 · ' + esc(d.btc.tag) + '</p>' +
            '<p class="k-val">$' + Number(d.btc.val).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' <span class="k-sub" style="font-weight:700">' + fmtPct(d.btc.chg, 1) + '</span></p>' +
            '<p class="k-sub">' + esc(d.btc.desc) + '</p></div>' +
        '</div>' +

        '<div class="stage-block">' +
          '<div class="bar-hd"><span>탈출 단계</span><strong class="' + (escSt >= 2 ? 'sell-c' : 'warn-c') + '">' + (escSt >= 1 ? '경고' : '안정') + ' ' + escSt + '/4</strong></div>' +
          '<div class="meter" style="margin-top:6px">' + meter(escSt, 4, 'sell') + '</div>' +
          '<p class="stage-desc">' + esc(d.escape_desc) + (d.escape_reasons && d.escape_reasons.length ? ' · ' + esc(d.escape_reasons.join(', ')) : '') + '</p>' +
        '</div>' +
        '<div class="stage-block">' +
          '<div class="bar-hd"><span>회복 단계</span><strong class="' + (recSt >= 2 ? 'buy-c' : '') + '">' + (recSt >= 3 ? '완료' : (recSt >= 2 ? '진행' : '미회복')) + ' ' + recSt + '/3</strong></div>' +
          '<div class="meter" style="margin-top:6px">' + meter(recSt, 3, 'buy') + '</div>' +
          '<p class="stage-desc">' + esc(d.recovery_desc) + (d.recovery_reasons && d.recovery_reasons.length ? ' · ' + esc(d.recovery_reasons.join(', ')) : '') +
            ' · QQQ ' + d.qqq.price + ' (' + esc(d.qqq.status) + ')</p>' +
        '</div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">거시 레짐 확장 (시장 체온)</h2><span class="card-meta">최근 60거래일 점선=기준선</span></div>' +
        '<p class="card-meta">VIX 기간구조·장단기 금리차·신용·시장 폭입니다. 각 카드에 "이 데이터에서 효과가 있었는지"를 솔직히 적었으니 방향 신호로 과신하지 마세요.</p>' +
        '<div style="margin-top:10px">' + regimeCardsHtml(reg) + '</div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">공포탐욕 지수</h2><span class="card-meta">' + esc(fng.as_of || '') + '</span></div>' +
        '<div class="seg scroll" id="fngTabs" role="group" aria-label="공포탐욕 지수 선택">' + fngTabs + '</div>' +
        '<div class="fng-head">' +
          '<canvas id="fngGauge" class="fng-gauge" aria-label="공포탐욕 게이지"></canvas>' +
          '<div>' +
            '<p class="fng-score">' + fng.score + '<span>/ 100</span></p>' +
            '<p class="fng-rating ' + (fng.score <= 44 ? 'down' : (fng.score >= 76 ? 'sell-c' : (fng.score >= 56 ? 'warn-c' : ''))) + '">' + esc(fng.rating) + ' · ' + esc(fng.label) + '</p>' +
            '<p class="card-meta" style="margin-top:2px">0 공포 ↔ 100 탐욕</p>' +
          '</div>' +
        '</div>' +
        '<div class="fng-mini-grid">' +
          '<div class="fng-mini"><p class="l">전일</p><p class="v">' + fng.prev + '</p></div>' +
          '<div class="fng-mini"><p class="l">1주</p><p class="v">' + fng.week + '</p></div>' +
          '<div class="fng-mini"><p class="l">1개월</p><p class="v">' + fng.month + '</p></div>' +
          '<div class="fng-mini"><p class="l">1년</p><p class="v">' + (fng.year == null ? '—' : fng.year) + '</p></div>' +
        '</div>' +
        '<div class="axes-box">' + axesHtml + '</div>' +
        '<div class="fng-hist-box">' +
          '<canvas id="fngHist" aria-label="최근 30일 공포탐욕 추이"></canvas>' +
          '<div class="fng-hist-foot"><span>최근 30일</span><span>최저 ' + fng.min + ' · 평균 ' + fng.avg + ' · 최고 ' + fng.max + '</span></div>' +
        '</div>' +
        '<p class="card-meta note">' + esc(fng.note || '') + '</p>' +
      '</div>';

    el.querySelectorAll('#fngTabs [data-fk]').forEach((b) => {
      b.addEventListener('click', () => {
        state.fngTab = b.dataset.fk;
        renderMacro();
      });
    });

    const gcv = $('fngGauge');
    if (gcv) drawGauge(gcv, fng.score);
    const hcv = $('fngHist');
    if (hcv) drawFngHist(hcv, fng.history || [], fng.score);

    // 거시 레짐 스파크라인
    if (reg) {
      const sparkMeta = {
        vix_term: { var: reg.vix_term && reg.vix_term.tone === 'warn' ? '--warn' : '--ma20', ref: 1.0 },
        yield_spread: { var: reg.yield_spread && reg.yield_spread.value < 0 ? '--sell' : '--ma60', ref: 0 },
        credit: { var: '--ma20', ref: 100 },
        breadth: { var: '--ma100', ref: 100 },
      };
      ['vix_term', 'yield_spread', 'credit', 'breadth'].forEach((k) => {
        const r = reg[k];
        if (!r || !r.ok) return;
        const cv = $('regSpark-' + k);
        const meta = sparkMeta[k];
        drawRegimeSpark(cv, r.history, meta.var, meta.ref);
      });
    }
  }

  function drawGauge(cv, score) {
    const { ctx, w, h } = prepCanvas(cv, 84);
    const cx = w / 2, cy = h - 8;
    const r = Math.max(24, Math.min(w / 2 - 12, h - 20));
    const segs = [
      [0, 25, cssVar('--fall')],
      [25, 45, cssVar('--ma20')],
      [45, 55, cssVar('--quiet')],
      [55, 75, cssVar('--warn')],
      [75, 100, cssVar('--sell')],
    ];
    ctx.lineWidth = 10;
    ctx.lineCap = 'butt';
    segs.forEach(([a0, a1, col]) => {
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI + (a0 / 100) * Math.PI, Math.PI + (a1 / 100) * Math.PI);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    const col = cssVar(ratingVar(score));
    const endAngle = Math.PI + (Math.max(1, Math.min(100, score)) / 100) * Math.PI;
    ctx.lineCap = 'round';
    ctx.strokeStyle = col;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI + 0.02, endAngle - 0.02);
    ctx.stroke();
    const kx = cx + r * Math.cos(endAngle), ky = cy + r * Math.sin(endAngle);
    ctx.beginPath(); ctx.arc(kx, ky, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = cssVar('--card'); ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = col; ctx.stroke();
    ctx.font = '10px Pretendard, system-ui, sans-serif';
    ctx.fillStyle = cssVar('--quiet'); ctx.globalAlpha = 0.9;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText('공포', 2, cy + 4);
    ctx.textAlign = 'right'; ctx.fillText('탐욕', w - 2, cy + 4);
    ctx.globalAlpha = 1;
  }

  function drawFngHist(cv, hist, currentScore) {
    const { ctx, w, h } = prepCanvas(cv, 112);
    if (!hist.length) return;
    const padL = 24, padR = 8, padT = 10, padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yOf = (v) => padT + (100 - v) / 100 * plotH;
    const xOf = (i) => padL + (hist.length <= 1 ? plotW / 2 : (i / (hist.length - 1)) * plotW);
    const quiet = cssVar('--quiet');
    const col = cssVar(ratingVar(currentScore != null ? currentScore : hist[hist.length - 1].s));

    ctx.font = '10px Pretendard, system-ui, sans-serif';
    [25, 50, 75].forEach((g) => {
      ctx.strokeStyle = quiet; ctx.globalAlpha = 0.2; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, yOf(g)); ctx.lineTo(w - padR, yOf(g)); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 0.85; ctx.fillStyle = quiet;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(g), padL - 5, yOf(g));
    });
    ctx.globalAlpha = 1;

    ctx.beginPath();
    hist.forEach((p, i) => { const x = xOf(i), y = yOf(p.s); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.lineTo(xOf(hist.length - 1), padT + plotH);
    ctx.lineTo(xOf(0), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = col; ctx.globalAlpha = 0.12; ctx.fill();
    ctx.globalAlpha = 1;

    ctx.beginPath();
    hist.forEach((p, i) => { const x = xOf(i), y = yOf(p.s); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();

    const lastI = hist.length - 1;
    ctx.beginPath(); ctx.arc(xOf(lastI), yOf(hist[lastI].s), 3.5, 0, Math.PI * 2);
    ctx.fillStyle = col; ctx.fill();

    ctx.fillStyle = quiet; ctx.globalAlpha = 0.9; ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left'; ctx.fillText(hist[0].t, padL, h - 4);
    ctx.textAlign = 'center'; ctx.fillText(hist[Math.floor(hist.length / 2)].t, padL + plotW / 2, h - 4);
    ctx.textAlign = 'right'; ctx.fillText(hist[lastI].t, w - padR, h - 4);
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------
  // 4) 스코어카드 탭
  // ---------------------------------------------------------------------
  function renderScore() {
    const el = $('panel-score');
    const s = curStock();
    if (!s) return;
    const sc = s.scorecard;
    const domCls = sc.dominant.startsWith('매수') ? 'buy' : (sc.dominant.startsWith('회피') ? 'sell' : 'warn');

    const lensesHtml = sc.lenses.map((l) => {
      const cls = stateCls(l.state);
      return '<div class="bar-row lens-row">' +
        '<div class="bar-hd"><span>' + esc(l.name) + '</span>' +
          '<span class="lens-val"><strong>' + l.score + '</strong><span class="pill pill-sm ' + cls + '">' + esc(l.state) + '</span></span></div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + Math.max(0, Math.min(100, l.score)) + '%"></div></div>' +
      '</div>';
    }).join('');

    const checksHtml = sc.checks.map((ck) => {
      return '<div class="check-item ' + (ck.ok ? 'ok' : 'no') + '">' +
        '<svg class="glyph" aria-hidden="true"><use href="#' + (ck.ok ? 'glyph-check-circle' : 'glyph-alert-circle') + '"></use></svg>' +
        '<div><p class="c-title">' + esc(ck.title) + '</p><p class="c-desc">' + esc(ck.desc) + '</p></div></div>';
    }).join('');

    const profOrder = ['trend', 'reverse', 'defense'];
    const profHtml = profOrder.map((k) => {
      const p = sc.profiles[k];
      if (!p) return '';
      const cls = p.fit >= 60 ? 'buy' : (p.fit >= 40 ? 'warn' : 'sell');
      const rows = [['상황', p.cond], ['진입', p.entry], ['손절', p.stop], ['목표', p.target]]
        .map(([t, d]) => '<div><dt>' + t + '</dt><dd>' + esc(d) + '</dd></div>').join('');
      return '<div class="card prof-card">' +
        '<div class="card-hd"><h3 class="prof-title">' + esc(p.name) + '</h3><span class="pill ' + cls + '">적합도 ' + p.fit + '</span></div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + Math.max(0, Math.min(100, p.fit)) + '%"></div></div>' +
        '<dl class="prof-dl">' + rows + '</dl>' +
      '</div>';
    }).join('');

    el.innerHTML =
      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">다중 관점 스코어카드</h2><span class="card-meta">4개 관점 합의 · ' + esc(s.quote.as_of) + '</span></div>' +
        '<div class="agree-row">' +
          '<div class="ring ' + domCls + '" style="--pct:' + sc.agree_pct + '%" role="img" aria-label="4개 관점 합의율 ' + sc.agree_pct + '%">' +
            '<div class="ring-in">' + sc.agree_pct + '%</div>' +
          '</div>' +
          '<div><p class="agree-title">' + esc(sc.dominant) + '</p><p class="agree-sub">' + esc(sc.summary) + '</p></div>' +
        '</div>' +
        '<div class="lens-list">' + lensesHtml + '</div>' +
        '<div class="check-list">' + checksHtml + '</div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">투자 성향 3종 적합도</h2><span class="card-meta">현재 시세 기준</span></div>' +
        '<p class="card-meta">각 성향에 맞는 상황·진입·손절·목표입니다. 적합도가 높을수록 지금 이 매매법에 유리한 장세입니다.</p>' +
        '<div class="profiles" style="margin-top:12px">' + profHtml + '</div>' +
      '</div>';
  }

  // ---------------------------------------------------------------------
  // 5) 백테스트 탭
  // ---------------------------------------------------------------------
  function renderBacktest() {
    const el = $('panel-backtest');
    const bt = SNAP.backtest;
    if (!bt) {
      el.innerHTML = '<div class="card"><p class="card-meta">백테스트 통계가 없습니다.</p></div>';
      return;
    }

    const cell = (st) => {
      if (!st || !st.n) return '<span class="muted">—</span>';
      if (st.badge === 'insufficient') return '<span class="muted">표본 부족</span>';
      return '<strong>' + st.win + '%</strong> / ' + fmtPct(st.avg);
    };

    const poolHtml = (pool) => {
      const b = pool.baseline;
      const baseRow = '<tr class="base-row">' +
        '<td>기준 (무조건부 진입)</td>' +
        '<td>' + Number(b['20'].n).toLocaleString('ko-KR') + '일</td>' +
        '<td>' + b['20'].win + '% / ' + fmtPct(b['20'].avg) + '</td>' +
        '<td>' + b['60'].win + '% / ' + fmtPct(b['60'].avg) + '</td>' +
        '<td>' + b['120'].win + '% / ' + fmtPct(b['120'].avg) + '</td>' +
        '<td>—</td><td>—</td><td>—</td></tr>';
      const rows = bt.tier_order.map((tier) => {
        const x = pool.tiers[tier];
        const st20 = x['20'], st60 = x['60'], st120 = x['120'];
        const badge = (st20 && st20.n) ? '<span class="bt-badge ' + st20.badge + '">' + (BADGE_NAME[st20.badge] || '') + '</span>' : '<span class="bt-badge insufficient">표본 없음</span>';
        const nCell = (st20 && st20.n) ? ('<strong>' + st20.n + '</strong> ' + badge) : badge;
        const ci = (st20 && st20.badge !== 'insufficient' && st20.ci95) ? (st20.ci95[0] + '~' + st20.ci95[1] + '%') : '—';
        const mdd = (st60 && st60.n && st60.badge !== 'insufficient') ? (st60.mdd_avg + '% / ' + st60.mdd_worst + '%') : '—';
        const months = (st20 && st20.n && st20.badge !== 'insufficient') ? (st20.months + '개월') : '—';
        return '<tr>' +
          '<td>' + esc(bt.labels[tier]) + '</td>' +
          '<td>' + nCell + '</td>' +
          '<td>' + cell(st20) + '</td>' +
          '<td>' + cell(st60) + '</td>' +
          '<td>' + cell(st120) + '</td>' +
          '<td>' + ci + '</td>' +
          '<td>' + mdd + '</td>' +
          '<td>' + months + '</td>' +
        '</tr>';
      }).join('');
      return '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">' + esc(pool.name) + '</h2><span class="card-meta">' + pool.symbols.length + '종목</span></div>' +
        '<div class="bt-scroll"><table class="bt-table">' +
          '<thead><tr><th>등급</th><th>N (20일) · 배지</th><th>+20일 승률 / 평균</th><th>+60일 승률 / 평균</th><th>+120일 승률 / 평균</th><th>20일 95% CI</th><th>MDD 평균 / 최악 (60일)</th><th>독립 개월</th></tr></thead>' +
          '<tbody>' + baseRow + rows + '</tbody>' +
        '</table></div>' +
        '<p class="bt-legend">각 칸은 승률 / 평균 수익률입니다. 표본 N<5는 숫자를 숨기고 "표본 부족", 5~19는 "참고용", 20 이상만 정식 표기합니다. MDD는 신호일 종가 진입 대비 기간 내 최저 종가 낙폭입니다.</p>' +
      '</div>';
    };

    const rulesHtml = bt.tier_order.map((t) => '<p><strong>' + esc(bt.labels[t]) + '</strong> — ' + esc(bt.rules[t]) + '</p>').join('');

    const stockRows = SNAP.watchlist.map((w) => {
      const s = SNAP.stocks[w.symbol];
      const bts = bt.stocks[w.symbol];
      const tier = s.grade;
      const gv = GRADE_VIEW[tier] || GRADE_VIEW.WATCH;
      const own = bts && bts.tiers ? bts.tiers[tier] : null;
      const st = own && own['20'] ? own['20'] : null;
      let nTxt = '—', winTxt = '—', avgTxt = '—';
      if (tier === 'CASH') {
        nTxt = '<span class="muted">제외</span>';
      } else if (st) {
        nTxt = String(st.n);
        if (st.badge === 'insufficient') {
          winTxt = '<span class="muted">표본 부족</span>';
          avgTxt = '<span class="muted">숨김</span>';
        } else {
          winTxt = st.win + '%';
          avgTxt = fmtPct(st.avg);
        }
      } else {
        nTxt = '0';
      }
      return '<tr>' +
        '<td><button type="button" class="sym-btn" data-gosym="' + esc(w.symbol) + '">' + esc(w.symbol) + '</button> <span class="muted">' + esc(s.name) + '</span></td>' +
        '<td><span class="grade-pill sm g-' + esc(tier) + '">' + esc(gv.emoji + ' ' + gv.name) + '</span></td>' +
        '<td>' + esc(w.typeLabel) + '</td>' +
        '<td>' + nTxt + '</td>' +
        '<td>' + winTxt + '</td>' +
        '<td>' + avgTxt + '</td>' +
      '</tr>';
    }).join('');

    el.innerHTML =
      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">10년 백테스트 · 검증 방법</h2><span class="card-meta">' + esc(bt.window) + '</span></div>' +
        '<p class="card-meta">' + esc(bt.method) + '</p>' +
        '<div class="bt-notes">' +
          rulesHtml +
          '<p style="margin-top:8px">' + esc(bt.notes.leverage) + '</p>' +
          '<p><strong>⚠ 편향·한계:</strong> ' + esc(bt.notes.bias) + '</p>' +
          '<p><strong>⚠ in-sample:</strong> ' + esc(bt.notes.insample) + '</p>' +
          '<p>' + esc(bt.notes.independent) + '</p>' +
          '<p>' + esc(bt.notes.badge) + ' ' + esc(bt.notes.disclaimer) + '</p>' +
        '</div>' +
      '</div>' +
      poolHtml(bt.pools.main) +
      poolHtml(bt.pools.lev) +
      '<div class="card">' +
        '<div class="card-hd"><h2 class="card-title">종목별 현재 등급 · 자체 표본</h2><span class="card-meta">기준일 ' + esc(bt.as_of) + '</span></div>' +
        '<p class="card-meta">각 종목의 현재 등급과, 그 종목이 과거에 같은 등급 신호를 낸 자체 표본(20일)입니다. 종목명을 누르면 요약으로 이동합니다.</p>' +
        '<div class="bt-scroll"><table class="bt-table" style="min-width:620px">' +
          '<thead><tr><th>종목</th><th>현재 등급</th><th>유형</th><th>자체 N (20일)</th><th>자체 +20일 승률</th><th>자체 +20일 평균</th></tr></thead>' +
          '<tbody>' + stockRows + '</tbody>' +
        '</table></div>' +
        '<p class="bt-legend">종목별 표본은 대개 5개 미만이라 숫자를 숨깁니다. 등급 판단의 근거는 위의 풀(비레버리지 20종목 / 레버리지 전용 3종목) 표본입니다.</p>' +
      '</div>';

    el.querySelectorAll('[data-gosym]').forEach((b) => {
      b.addEventListener('click', () => {
        selectSymbol(b.dataset.gosym);
        switchTab('summary');
      });
    });
  }

  // ---------------------------------------------------------------------
  // 부가: 상단/푸터/페이지 실시간 갱신
  // ---------------------------------------------------------------------
  function renderChrome() {
    $('topMeta').textContent = '미장 ' + SNAP.watchlist.length + '종 · 기준 ' + SNAP.meta.generated_at + ' · 등급 규칙 ' + (SNAP.meta.grade_rules_version || 'v2');
    $('footStamp').textContent = '데이터 기준 ' + SNAP.meta.generated_at + ' · 출처 ' + SNAP.meta.source;
    $('foot').hidden = false;
    const live = $('liveNote');
    if (liveCryptoAt) {
      live.hidden = false;
      live.textContent = '암호화폐 공포탐욕 실시간 갱신 · ' + liveCryptoAt + ' KST (api.alternative.me)';
    }
    const btn = $('refreshBtn');
    if (isPagesMode()) btn.hidden = false;
  }

  function isPagesMode() {
    return !window.__STOCK_SNAPSHOT__ || window.__STOCK_MODE__ === 'pages';
  }

  function kstParts(tsSec) {
    const d = new Date((tsSec + 9 * 3600) * 1000);
    const iso = d.toISOString();
    return { md: iso.slice(5, 10), isoDate: iso.slice(0, 10) };
  }

  async function tryLiveCryptoRefresh() {
    const apiUrl = window.__STOCK_CRYPTO_API__;
    if (!apiUrl || !isPagesMode()) return;
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(apiUrl, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(to);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const rows = (j.data || []).map((r) => {
        const ts = Number(r.timestamp);
        const p = kstParts(ts);
        return { ts, md: p.md, isoDate: p.isoDate, s: Number(r.value) };
      }).sort((a, b) => a.ts - b.ts);
      if (rows.length < 2) return;
      const hist = rows.slice(-30);
      const latest = hist[hist.length - 1];
      const scores = hist.map((x) => x.s);
      const prev = SNAP.macro.fng.CRYPTO || {};
      SNAP.macro.fng.CRYPTO = {
        key: 'CRYPTO',
        label: prev.label || '암호화폐',
        score: latest.s,
        rating: ratingFor(latest.s),
        prev: hist[hist.length - 2].s,
        week: hist[Math.max(0, hist.length - 8)].s,
        month: hist[0].s,
        year: prev.year != null ? prev.year : hist[0].s,
        axes: [{ name: 'Alternative.me 공포탐욕', score: latest.s }],
        history: hist.map((x) => ({ t: x.md, s: x.s })),
        min: Math.min(...scores),
        avg: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
        max: Math.max(...scores),
        as_of: latest.isoDate,
        note: 'Alternative.me Crypto Fear & Greed (최근 30일 · 실시간 갱신)',
      };
      const now = new Date();
      liveCryptoAt = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      renderChrome();
      if (state.tab === 'macro') renderMacro();
    } catch (e) {
      // 실패 시 스냅샷 값 유지 (조용히 무시)
    }
  }

  async function reloadPagesSnapshot() {
    const btn = $('refreshBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('stock-data/snapshot.json?ts=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.stocks && data.macro) {
        SNAP = data;
        if (!SNAP.stocks[state.symbol]) state.symbol = SNAP.watchlist[0].symbol;
        renderChrome();
        renderFilters();
        renderChips();
        switchTab(state.tab);
        await tryLiveCryptoRefresh();
      }
    } catch (e) {
      // 네트워크 실패 시 기존 화면 유지
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------
  // 부트스트랩
  // ---------------------------------------------------------------------
  async function boot() {
    // 강제 테마 지원: ?theme=dark 또는 ?theme=light (지정 없으면 OS 설정을 따름)
    try {
      const tp = new URLSearchParams(location.search).get('theme');
      if (tp === 'dark' || tp === 'light') document.documentElement.setAttribute('data-theme', tp);
    } catch (e) { /* ignore */ }
    if (window.__STOCK_SNAPSHOT__) {
      SNAP = window.__STOCK_SNAPSHOT__;
    } else {
      try {
        const res = await fetch('stock-data/snapshot.json', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        SNAP = await res.json();
      } catch (e) {
        $('bootError').hidden = false;
        $('topMeta').textContent = '데이터를 불러오지 못했습니다';
        return;
      }
    }
    if (!SNAP || !SNAP.stocks || !SNAP.macro) {
      $('bootError').hidden = false;
      return;
    }

    const wl = SNAP.watchlist || [];
    let savedSym = null;
    let savedTab = null;
    try {
      savedSym = sessionStorage.getItem(SS_LAST);
      savedTab = sessionStorage.getItem(SS_TAB);
    } catch (e) { /* ignore */ }
    state.symbol = (savedSym && SNAP.stocks[savedSym]) ? savedSym : (wl[0] ? wl[0].symbol : Object.keys(SNAP.stocks)[0]);
    if (savedTab && TAB_IDS.includes(savedTab)) state.tab = savedTab;
    const nBars = (SNAP.stocks[state.symbol].chart.bars || []).length;
    state.chart.size = Math.min(120, nBars || 120);

    $('stockBar').hidden = false;
    renderChrome();
    renderFilters();
    renderChips();

    document.querySelectorAll('#tabs [data-tab]').forEach((b) => {
      b.addEventListener('click', () => switchTab(b.dataset.tab));
    });
    bindSearch();
    bindChart();
    const refBtn = $('refreshBtn');
    if (refBtn) refBtn.addEventListener('click', reloadPagesSnapshot);

    switchTab(state.tab);
    if (isPagesMode()) tryLiveCryptoRefresh();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
