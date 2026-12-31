/* 주식 매매 타이밍 v3~v6 공용 스크립트 (외부 라이브러리 없음) */
(function () {
  'use strict';
  var ST36 = {};

  ST36.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  ST36.load = function (url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  };

  ST36.n = function (v, d) {
    if (v == null || isNaN(v)) return '—';
    d = d == null ? 2 : d;
    var s = Number(v).toFixed(d);
    var neg = s.charAt(0) === '-';
    if (neg) s = s.slice(1);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '−' : '') + parts.join('.');
  };
  ST36.n0 = function (v) { return ST36.n(v, 0); };
  ST36.pct = function (v, d, noSign) {
    if (v == null || isNaN(v)) return '—';
    d = d == null ? 1 : d;
    var x = Number(v);
    return (noSign ? '' : (x > 0 ? '+' : '')) + x.toFixed(d).replace('-', '−') + '%';
  };
  ST36.cls = function (v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'mute'); };

  /* ISO 날짜(YYYY-MM-DD)의 한국어 요일 한 글자 — UTC 자정 기준이라 기기 타임존과 무관 */
  ST36.weekdayKo = function (iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso == null ? '' : iso));
    if (!m) return '';
    var y = +m[1], mo = +m[2], d = +m[3];
    var t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return '';
    return ['일', '월', '화', '수', '목', '금', '토'][t.getUTCDay()];
  };

  ST36.badge = function (text, kind) {
    return '<span class="badge ' + (kind || 'fill') + '">' + ST36.esc(text) + '</span>';
  };

  ST36.dots = function (flags, tips, na) {
    var h = '<span class="dots" aria-hidden="true">';
    for (var i = 0; i < flags.length; i++) {
      var t = (tips && tips[i]) ? ' title="' + ST36.esc(tips[i]) + '"' : '';
      if (na) h += '<i class="na"' + t + '></i>';
      else h += '<i class="' + (flags[i] ? 'on' : '') + '"' + t + '></i>';
    }
    return h + '</span>';
  };

  ST36.store = {
    get: function (k, d) {
      try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    }
  };

  /* 레짐 계기판 HTML */
  ST36.regimeHTML = function (data) {
    var r = data.regime, m = data.market;
    var on = r.components.filter(function (c) { return c.ok; }).length;
    var h = '';
    h += '<div class="tiles" style="margin-bottom:10px">' +
      '<div class="tile"><div class="k">현재 레짐</div><div class="v">' + ST36.esc(r.stateLabel) + ' <span class="mute" style="font-size:13px">(' + r.state + ')</span></div><div class="s">' + ST36.esc(r.since) + '부터 · QQQ 200일선 ' + m.qqq.belowStreak + '일 연속 아래</div></div>' +
      '<div class="tile"><div class="k">레짐 점수</div><div class="v">' + on + ' <span class="mute" style="font-size:13px">/ 7</span></div><div class="s">5점 이상 Risk-On · 200선 아래 2일 연속이면 Risk-Off</div></div>' +
      '<div class="tile"><div class="k">위험자산 배수</div><div class="v">× ' + r.factor.toFixed(2) + '</div><div class="s">RO 1.0 · Neutral 0.6 · Risk-Off 0.25 (나머지 SGOV)</div></div>' +
      '</div>';
    h += '<div class="gauge">';
    for (var i = 0; i < 7; i++) h += '<i class="' + (i < on ? 'on' : '') + '"></i>';
    h += '</div><div class="gauge-lbl"><span>0 · 전면 방어</span><span>7 · 전면 공격</span></div>';
    h += '<ul class="checks">';
    r.components.forEach(function (c) {
      h += '<li><span class="ck ' + (c.ok ? 'on' : 'no') + '">' + (c.ok ? '✓' : '·') + '</span>' +
        '<span class="cl"><b>' + c.n + '. ' + ST36.esc(c.name) + '</b> <span class="mute">' + ST36.esc(c.rule) + '</span></span>' +
        '<span class="cv">' + ST36.esc(c.value) + '</span></li>';
    });
    h += '</ul>';
    return h;
  };

  /* 코어 배분 계산기 (v5·v6 공용) */
  ST36.mountCoreCalc = function (root, data) {
    var cores = data.v5.cores;
    var curFactor = data.regime.factor;
    var state = { key: 'B', factor: curFactor };
    var factorOpts = [
      { k: 'cur', label: '현재 레짐 (' + data.regime.state + ' ×' + curFactor.toFixed(2) + ')', f: curFactor },
      { k: 'N', label: 'Neutral ×0.60', f: 0.6 },
      { k: 'RO', label: 'Risk-On ×1.00', f: 1.0 }
    ];

    function coreOf(k) { for (var i = 0; i < cores.length; i++) if (cores[i].key === k) return cores[i]; return cores[1]; }

    function render() {
      var c = coreOf(state.key);
      var h = '';
      h += '<div class="chips-row" role="group" aria-label="코어 조합 선택">';
      cores.forEach(function (x) {
        h += '<button type="button" class="fchip" data-core="' + x.key + '" aria-pressed="' + (x.key === state.key) + '">' +
          x.key + ' · ' + ST36.esc(x.name) + ' <span class="cnt">' + x.weights.map(function (w) { return w[0] + w[1]; }).join('/') + '</span></button>';
      });
      h += '</div>';
      h += '<div class="chips-row" role="group" aria-label="레짐 배수 미리보기">';
      factorOpts.forEach(function (o) {
        h += '<button type="button" class="fchip" data-factor="' + o.f + '" aria-pressed="' + (o.f === state.factor) + '">' + o.label + '</button>';
      });
      h += '</div>';

      // 배분 막대
      var rest = 1;
      h += '<div class="bars">';
      c.weights.forEach(function (w) {
        var t = w[1] / 100 * state.factor;
        rest -= t;
        var barCls = (w[0] === 'QLD') ? 'lev' : '';
        h += '<div class="bar-row"><span class="bl">' + w[0] + '</span><div class="bar"><i class="' + barCls + '" style="width:' + Math.min(100, t * 100).toFixed(1) + '%"></i></div><span class="bv">' + (t * 100).toFixed(2).replace(/\.?0+$/, '') + '% <span class="mute">· 기본 ' + w[1] + '%</span></span></div>';
      });
      h += '<div class="bar-row"><span class="bl">SGOV</span><div class="bar"><i class="cash" style="width:' + Math.min(100, rest * 100).toFixed(1) + '%"></i></div><span class="bv">' + (rest * 100).toFixed(2).replace(/\.?0+$/, '') + '% <span class="mute">· 현금성</span></span></div>';
      h += '</div>';

      // 지표
      var rg = c.regime, st = c.static;
      h += '<div class="tiles" style="margin-top:12px">' +
        '<div class="tile"><div class="k">v5 레짐 CAGR</div><div class="v">' + ST36.n(rg.cagr, 1) + '%</div><div class="s">정적 ' + ST36.n(st.cagr, 1) + '% · QQQ ' + ST36.n(data.backtest.brief.cagr, 1) + '%</div></div>' +
        '<div class="tile"><div class="k">최대 낙폭 MDD</div><div class="v">' + ST36.n(rg.mdd, 1) + '%</div><div class="s">정적 ' + ST36.n(st.mdd, 1) + '% · QQQ ' + ST36.n(data.backtest.brief.mdd, 1) + '%</div></div>' +
        '<div class="tile"><div class="k">Sharpe</div><div class="v">' + ST36.n(rg.sharpe, 2) + '</div><div class="s">정적 ' + ST36.n(st.sharpe, 2) + ' · 변동성 ' + ST36.n(rg.vol, 1) + '%</div></div>' +
        '<div class="tile"><div class="k">2022년 수익</div><div class="v">' + ST36.pct(rg.y2022, 1) + '</div><div class="s">정적 ' + ST36.pct(st.y2022, 1) + ' · QQQ ' + ST36.pct(data.backtest.brief.y2022, 1) + '</div></div>' +
        '<div class="tile"><div class="k">OOS 2024~26 CAGR</div><div class="v">' + ST36.n(rg.oosCagr, 1) + '%</div><div class="s">정적 ' + ST36.n(st.oosCagr, 1) + '% · 연 회전 ' + ST36.n(rg.turnover, 1) + '회</div></div>' +
        '<div class="tile"><div class="k">구성</div><div class="v sm">' + c.weights.map(function (w) { return w[0] + ' ' + w[1]; }).join(' · ') + '</div><div class="s">' + ST36.esc(c.note) + '</div></div>' +
        '</div>';
      h += '<p class="note">현재 레짐 ' + data.regime.state + '에서는 위험자산에 기본 비중의 ×' + curFactor.toFixed(2) + '만 투입하고, 나머지는 SGOV(단기 국채)로 둡니다. 레짐 배수 미리보기를 바꿔 Neutral·Risk-On일 때의 목표 비중을 확인할 수 있어요. QQQ가 200일선을 2일 연속 회복하면 N(×0.60), 점수 5 이상이면 RO(×1.00)로 단계 상향합니다.</p>';
      root.innerHTML = h;
    }

    root.addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-core],button[data-factor]');
      if (!b) return;
      if (b.hasAttribute('data-core')) state.key = b.getAttribute('data-core');
      if (b.hasAttribute('data-factor')) state.factor = parseFloat(b.getAttribute('data-factor'));
      render();
    });
    render();
  };

  /* 탭 (버튼 data-tab, 패널 id="tp-"+tab) */
  ST36.initTabs = function (nav, panels, onShow) {
    nav.addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-tab]');
      if (!b) return;
      var k = b.getAttribute('data-tab');
      Array.prototype.forEach.call(nav.querySelectorAll('button[data-tab]'), function (x) {
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
      });
      Array.prototype.forEach.call(panels, function (p) { p.hidden = (p.id !== 'tp-' + k); });
      if (onShow) onShow(k);
    });
  };

  /* 구간별 터치 확률 보간 (SOXL 래더용) */
  ST36.touchProb = function (soxl, gainPct, horizon) {
    var g = soxl.touchGains, arr = soxl.touch[horizon];
    if (!arr || gainPct > g[g.length - 1] + 0.01) return null;
    if (gainPct <= g[0]) return arr[0];
    for (var i = 1; i < g.length; i++) {
      if (gainPct <= g[i]) {
        var t = (gainPct - g[i - 1]) / (g[i] - g[i - 1]);
        return Math.round(arr[i - 1] + (arr[i] - arr[i - 1]) * t);
      }
    }
    return arr[arr.length - 1];
  };

  ST36.qs = function (sel, root) { return (root || document).querySelector(sel); };
  ST36.qsa = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  window.ST36 = ST36;
})();
