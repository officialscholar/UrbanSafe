/* 资料清单 —— UrbanSafe 插件
 *
 * 数据来自《房屋市政工程施工现场安全资料全套目录（V1.1）》.docx，
 * 由 plugins\doc-list\tools\build-doclist.py 解析成 data\doclist.js（17 类 172 项），
 * 编制依据的文号 / 标准号 / 官方链接来自同目录 data\basis-links.json。本文件只管画。
 *
 * 界面约定（与「操作规程」插件同一套语言）：
 *   · 顶部一条工具栏：类别下拉 + 完成情况下拉 + 搜索框 + 计数，没有别的按钮；
 *   · 下面一张卡：标题显示当前视图名称，正文是表格；
 *   · 颜色、字号、间距全部取宿主变量，深浅色自动跟。
 *
 * 完成情况只存在插件自己的键值里（plugin_kv，单键 status 存 {"3|1.2":"done"}），
 * 不碰业务库；默认「未完成」不落库，只落用户改过的那几项。
 */
(function () {
  'use strict';

  var PLUGIN_ID = 'doc-list';
  var KEY_ST = 'status';
  var DATA = null;
  var STATUS = {};

  /* 完成情况：值 → 名称 + 配色。颜色只用在圆点上，文字仍取正文色，深浅色都过对比度 */
  var ST = [
    { k: 'todo', name: '未完成', cls: 'is-todo' },
    { k: 'done', name: '已完成', cls: 'is-done' },
    { k: 'day', name: '日任务', cls: 'is-day' },
    { k: 'week', name: '周任务', cls: 'is-week' },
    { k: 'month', name: '月任务', cls: 'is-month' },
    { k: 'quarter', name: '季度任务', cls: 'is-quarter' },
    { k: 'half', name: '半年任务', cls: 'is-half' },
    { k: 'year', name: '年度任务', cls: 'is-year' },
  ];
  var ST_MAP = {};
  ST.forEach(function (s) {
    ST_MAP[s.k] = s;
  });

  var SVG = function (d) {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'
    );
  };
  var ICON_CHEV = SVG('<path d="M6 9.5l6 6 6-6"/>');
  var ICON_CHECK = SVG('<path d="M4.5 12.5l5 5 10-11"/>');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 关键词高亮：先转义再包 <mark> */
  function mark(text, kw) {
    var safe = esc(text);
    if (!kw) return safe;
    try {
      return safe.replace(new RegExp(esc(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), function (m) {
        return '<mark>' + m + '</mark>';
      });
    } catch (e) {
      return safe;
    }
  }

  function stOf(item) {
    return STATUS[item.__k] || 'todo';
  }

  /** 数据脚本加载：ctx.asset 给的是插件目录里的文件地址 */
  function loadData(ctx) {
    return new Promise(function (resolve, reject) {
      if (window.__URB_DOCLIST__) {
        resolve(window.__URB_DOCLIST__);
        return;
      }
      var s = document.createElement('script');
      var done = false;
      s.src = ctx.asset('data/doclist.js');
      s.async = true;
      s.onload = function () {
        done = true;
        if (window.__URB_DOCLIST__) resolve(window.__URB_DOCLIST__);
        else reject(new Error('资料数据脚本已加载，但没有读到内容'));
      };
      s.onerror = function () {
        done = true;
        reject(new Error('读不到资料数据：' + s.src));
      };
      document.head.appendChild(s);
      window.setTimeout(function () {
        if (!done) reject(new Error('读取资料数据超时'));
      }, 8000);
    });
  }

  UrbanSafePlugins.register({
    id: PLUGIN_ID,

    render: function (el, ctx) {
      var state = { view: 'catalog', type: 0, q: '', st: '' };
      var destroyed = false;
      var saveTimer = null;
      var stKey = '';       // 正在编辑的单元格（'3|1.2'）
      var stAnchor = null;  // 正在编辑的胶囊按钮
      /* 完成情况按工程分开存：status/<工程id>。资料"收齐没"是逐项目的事，
         以前一个键全工程共用，切工程会看到别的项目勾的状态。 */
      var pid = (ctx.project && ctx.project.id) || 'default';
      function stKeyName() {
        return KEY_ST + '/' + pid;
      }

      el.innerHTML =
        '<div class="dl">' +
        '  <div class="dl-bar">' +
        '    <div class="dl-select">' +
        '      <button type="button" class="input dl-dir" data-act="pick" aria-haspopup="listbox" aria-expanded="false" aria-label="选择资料类别">' +
        '        <span class="dl-dir-text" data-dir-text>总目录</span>' +
        '        <span class="dl-dir-chev">' + ICON_CHEV + '</span>' +
        '      </button>' +
        '      <div class="dl-pick" data-pick hidden><div class="dl-pick-in" data-pick-in role="listbox" aria-label="资料类别"></div></div>' +
        '    </div>' +
        '    <div class="dl-select dl-select-st">' +
        '      <button type="button" class="input dl-dir dl-dir-st" data-act="st-dir" aria-haspopup="listbox" aria-expanded="false" aria-label="按完成情况筛选">' +
        '        <i class="dl-dot" data-st-dot hidden></i>' +
        '        <span class="dl-dir-text" data-st-text>全部状态</span>' +
        '        <span class="dl-dir-chev">' + ICON_CHEV + '</span>' +
        '      </button>' +
        '      <div class="dl-pick dl-pick-st" data-st-dir hidden><div class="dl-pick-in" data-st-dir-in role="listbox" aria-label="完成情况"></div></div>' +
        '    </div>' +
        '    <input class="input dl-search" data-search placeholder="搜索资料名称 / 责任人 / 依据" aria-label="搜索资料">' +
        '    <span class="dl-count" data-count></span>' +
        '  </div>' +
        '  <div class="card dl-main">' +
        '    <div class="card-head">' +
        '      <span class="card-title" data-title>资料清单</span>' +
        '      <span class="card-hint" data-hint></span>' +
        '    </div>' +
        '    <div class="dl-body" data-body><div class="dl-empty">正在读取资料清单…</div></div>' +
        '  </div>' +
        '</div>';

      var $ = function (sel) {
        return el.querySelector(sel);
      };
      var bodyEl = $('[data-body]');
      var titleEl = $('[data-title]');
      var hintEl = $('[data-hint]');
      var countEl = $('[data-count]');
      var dirTextEl = $('[data-dir-text]');
      var dirBtn = $('[data-act="pick"]');
      var pickEl = $('[data-pick]');
      var pickInEl = $('[data-pick-in]');
      var stDirBtn = $('[data-act="st-dir"]');
      var stDirEl = $('[data-st-dir]');
      var stDirInEl = $('[data-st-dir-in]');
      var stTextEl = $('[data-st-text]');
      var stDotEl = $('[data-st-dot]');
      var searchEl = $('[data-search]');

      /* 单元格胶囊的面板要 portal 到 body：.dl-body 是滚动容器，放里面会被裁掉 */
      var spEl = document.createElement('div');
      spEl.className = 'dl-stpick';
      spEl.hidden = true;
      spEl.innerHTML = '<div class="dl-sp-in" role="listbox" aria-label="完成情况"></div>';
      document.body.appendChild(spEl);
      var spInEl = spEl.firstChild;

      /* ---------------- 完成情况：算、存、画 ---------------- */

      function allDist() {
        var d = { todo: 0 };
        ST.forEach(function (s) {
          d[s.k] = 0;
        });
        DATA.types.forEach(function (t) {
          t.items.forEach(function (r) {
            d[stOf(r)] = (d[stOf(r)] || 0) + 1;
          });
        });
        return d;
      }

      function totalItems() {
        var n = 0;
        DATA.types.forEach(function (t) {
          n += t.items.length;
        });
        return n;
      }

      function saveStatus() {
        if (saveTimer) window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(function () {
          if (destroyed) return;
          ctx.data.set(stKeyName(), JSON.stringify(STATUS)).catch(function () {});
        }, 400);
      }

      function setStatus(key, k) {
        if (!key) return;
        if (k === 'todo') delete STATUS[key];
        else STATUS[key] = k;
        saveStatus();
      }

      /** 选项行：圆点 + 名称 + 右侧计数 / 勾 */
      function stOptionsHtml(cur, dist) {
        return ST.map(function (s) {
          var on = cur === s.k;
          return (
            '<button type="button" role="option" data-k="' + s.k + '" aria-selected="' + (on ? 'true' : 'false') + '"' +
            (on ? ' class="is-cur"' : '') + '>' +
            '<i class="dl-dot ' + s.cls + '"></i>' +
            '<span>' + s.name + '</span>' +
            (dist ? '<em>' + dist[s.k] + '</em>' : on ? '<em class="dl-tick">' + ICON_CHECK + '</em>' : '<em></em>') +
            '</button>'
          );
        }).join('');
      }

      function paintStDir() {
        var dist = allDist();
        var cur = state.st;
        var html =
          '<button type="button" role="option" data-k="" aria-selected="' + (cur ? 'false' : 'true') + '"' +
          (cur ? '' : ' class="is-cur"') + '>' +
          '<i class="dl-dot dl-dot-all"></i><span>全部状态</span><em>' + totalItems() + '</em></button>' +
          '<p class="dl-pick-group">按完成情况</p>' +
          stOptionsHtml(cur, dist);
        stDirInEl.innerHTML = html;
      }

      function syncStUI() {
        var s = state.st ? ST_MAP[state.st] : null;
        stTextEl.textContent = s ? s.name : '全部状态';
        stDirBtn.title = s ? '按完成情况筛选：' + s.name : '按完成情况筛选';
        stDotEl.hidden = !s;
        stDotEl.className = 'dl-dot ' + (s ? s.cls : '');
      }

      function paintStPick() {
        var cur = stOf({ __k: stKey });
        spInEl.innerHTML = '<p class="dl-pick-group">完成情况</p>' + stOptionsHtml(cur, null);
      }

      function openStPick(btn) {
        if (!btn) {
          stKey = '';
          stAnchor = null;
          spEl.hidden = true;
          return;
        }
        stKey = btn.getAttribute('data-st');
        stAnchor = btn;
        paintStPick();
        // 先放到屏幕外量尺寸，再贴到按钮下面（贴不下就翻到上面）
        spEl.style.left = '-9999px';
        spEl.style.top = '0px';
        spEl.hidden = false;
        var r = btn.getBoundingClientRect();
        var w = spEl.offsetWidth;
        var h = spEl.offsetHeight;
        var left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
        var top = r.bottom + 6;
        if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
        spEl.style.left = left + 'px';
        spEl.style.top = top + 'px';
        var on = spInEl.querySelector('.is-cur');
        if (on) on.scrollIntoView({ block: 'nearest' });
      }

      /* ---------------- 下拉：分组列出总目录 / 编制依据 / 17 类 ---------------- */

      function paintPick() {
        if (!DATA) return;
        // 搜索态下拉不高亮任何一项，免得看着像「当前就在总目录」
        var cur = state.q.trim() ? '' : state.view;
        var html = '<p class="dl-pick-group">目录</p>';
        html +=
          '<button type="button" role="option" data-jump="catalog" aria-selected="' +
          (cur === 'catalog' ? 'true' : 'false') +
          '"' + (cur === 'catalog' ? ' class="is-cur"' : '') + '>' +
          '<span>总目录</span><em>' + DATA.types.length + ' 类</em></button>';
        html +=
          '<button type="button" role="option" data-jump="basis" aria-selected="' +
          (cur === 'basis' ? 'true' : 'false') +
          '"' + (cur === 'basis' ? ' class="is-cur"' : '') + '>' +
          '<span>编制依据</span><em>' + DATA.basis.length + ' 项</em></button>';
        html += '<p class="dl-pick-group">资料类别</p>';
        DATA.types.forEach(function (t, i) {
          var on = cur === 'type' && state.type === i;
          html +=
            '<button type="button" role="option" data-jump="' + i + '" aria-selected="' + (on ? 'true' : 'false') +
            '"' + (on ? ' class="is-cur"' : '') + '>' +
            '<span>' + t.catalogNo + '　' + esc(t.name) + '</span><em>' + t.items.length + ' 项</em></button>';
        });
        pickInEl.innerHTML = html;
      }

      function viewName() {
        if (!DATA) return '资料清单';
        if (state.view === 'catalog') return '总目录';
        if (state.view === 'basis') return '编制依据';
        return DATA.types[state.type].name;
      }

      function openPick(open) {
        pickEl.hidden = !open;
        dirBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) {
          openStDir(false);
          paintPick();
          var cur = pickInEl.querySelector('.is-cur');
          if (cur) cur.scrollIntoView({ block: 'nearest' });
        }
      }

      function openStDir(open) {
        stDirEl.hidden = !open;
        stDirBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) {
          openPick(false);
          paintStDir();
          var cur = stDirInEl.querySelector('.is-cur');
          if (cur) cur.scrollIntoView({ block: 'nearest' });
        }
      }

      function go(next, type) {
        state.view = next;
        if (typeof type === 'number') state.type = type;
        searchEl.value = '';
        state.q = '';
        dirTextEl.textContent = viewName();
        openPick(false);
        paint();
        bodyEl.scrollTop = 0;
      }

      /** 选了筛选条件就跳到第一个有这类资料的类别，免得在总目录里看着没反应 */
      function applySt(k) {
        state.st = k;
        syncStUI();
        openStDir(false);
        if (k && state.view === 'catalog' && !state.q.trim()) {
          var idx = -1;
          DATA.types.forEach(function (t, i) {
            if (idx >= 0) return;
            if (t.items.some(function (r) { return stOf(r) === k; })) idx = i;
          });
          if (idx >= 0) {
            state.view = 'type';
            state.type = idx;
            dirTextEl.textContent = viewName();
          }
        }
        paint();
        bodyEl.scrollTop = 0;
      }

      /* ---------------- 表格 ---------------- */

      function pillHtml(r) {
        var s = ST_MAP[stOf(r)];
        return (
          '<button type="button" class="dl-pill ' + s.cls + '" data-st="' + esc(r.__k) + '" title="点击设置完成情况">' +
          '<i class="dl-dot"></i><span>' + s.name + '</span></button>'
        );
      }

      function passSt(r) {
        return !state.st || stOf(r) === state.st;
      }

      /** head=false 时不出表头（搜索结果里只有第一组带表头，避免滚动时多个 sticky 叠在一起） */
      function detailTable(rows, kw, head) {
        var list = rows.filter(passSt);
        if (!list.length && head !== false) {
          return '<div class="dl-empty">这一类里没有「' + esc(ST_MAP[state.st].name) + '」的资料。</div>';
        }
        var thead =
          head === false
            ? ''
            : '<thead><tr><th class="c-no">序号</th><th class="c-st">完成情况</th><th>资料名称</th>' +
              '<th class="c-owner">责任人</th><th class="c-when">形成时点</th><th class="c-basis">依据</th></tr></thead>';
        return (
          '<table class="dl-tb">' + thead + '<tbody>' +
          list.map(function (r) {
            return (
              '<tr><td class="c-no">' + esc(r.no) + '</td>' +
              '<td class="c-st">' + pillHtml(r) + '</td>' +
              '<td class="c-name">' + mark(r.name, kw) + '</td>' +
              '<td class="c-owner">' + mark(r.owner, kw) + '</td>' +
              '<td class="c-when">' + mark(r.when, kw) + '</td>' +
              '<td class="c-basis">' + mark(r.basis, kw) + '</td></tr>'
            );
          }).join('') +
          '</tbody></table>'
        );
      }

      function catalogHtml() {
        return (
          '<table class="dl-tb dl-cat">' +
          '<thead><tr><th class="c-no">类号</th><th>资料类别</th>' +
          '<th class="c-clause">标准条款</th><th class="c-num">项数</th></tr></thead>' +
          '<tbody>' +
          DATA.catalog.map(function (c, i) {
            return (
              '<tr class="dl-jump" tabindex="0" role="button" data-type="' + i + '" title="查看这一类">' +
              '<td class="c-no">' + esc(c.no) + '</td>' +
              '<td class="c-name">' + esc(c.name) + '</td>' +
              '<td class="c-clause">' + esc(c.clause) + '</td>' +
              '<td class="c-num">' + c.count + '</td></tr>'
            );
          }).join('') +
          '</tbody></table>'
        );
      }

      /** 编制依据：序号 / 文件名称 / 文号 / 标准号 / 备注 / 官方链接 */
      function basisHtml() {
        return (
          '<table class="dl-tb dl-basis">' +
          '<thead><tr><th class="c-no">序号</th><th>文件名称</th>' +
          '<th class="c-docno">文号</th><th class="c-stdno">标准号</th>' +
          '<th class="c-note">备注</th><th class="c-link">官方链接</th></tr></thead>' +
          '<tbody>' +
          DATA.basis.map(function (b) {
            var link = b.link
              ? '<button type="button" class="dl-link" data-open="' + esc(b.link) + '" title="' + esc(b.link) + '">' +
                '查看原文</button>'
              : '<span class="dl-noline">未公开</span>';
            return (
              '<tr><td class="c-no">' + esc(b.no) + '</td>' +
              '<td class="c-name">' + esc(b.name) + '</td>' +
              '<td class="c-docno">' + esc(b.docNo || '—') + '</td>' +
              '<td class="c-stdno">' + esc(b.stdNo || '—') + '</td>' +
              '<td class="c-note">' + esc(b.note || '—') + '</td>' +
              '<td class="c-link">' + link + '</td></tr>'
            );
          }).join('') +
          '</tbody></table>'
        );
      }

      /** 搜索：跨 17 类，按类分组 */
      function searchGroups(kw) {
        var needle = kw.toLowerCase();
        var groups = [];
        var hits = 0;
        var total = 0;
        DATA.types.forEach(function (t) {
          var inName = t.name.toLowerCase().indexOf(needle) >= 0;
          var rows = t.items.filter(function (r) {
            if (!inName) {
              var hay = (r.name + ' ' + r.owner + ' ' + r.when + ' ' + r.basis).toLowerCase();
              if (hay.indexOf(needle) < 0) return false;
            }
            return passSt(r);
          });
          if (rows.length) {
            hits += rows.length;
            groups.push({ t: t, rows: rows });
          }
        });
        // 命中但被状态筛掉的不算
        DATA.types.forEach(function (t) {
          var inName = t.name.toLowerCase().indexOf(needle) >= 0;
          t.items.forEach(function (r) {
            if (inName || (r.name + ' ' + r.owner + ' ' + r.when + ' ' + r.basis).toLowerCase().indexOf(needle) >= 0) {
              total += 1;
            }
          });
        });
        return { groups: groups, hits: hits, total: total };
      }

      function searchHtml(kw) {
        var res = searchGroups(kw);
        if (!res.groups.length) {
          return (
            '<div class="dl-empty">' + (state.st && res.total
              ? '有 ' + res.total + ' 项命中「' + esc(kw) + '」，但都不是「' + esc(ST_MAP[state.st].name) + '」。'
              : '没有找到「' + esc(kw) + '」，换个词试试：资料名称、责任人、标准号都行。') +
            '</div>'
          );
        }
        return res.groups
          .map(function (g, i) {
            return (
              '<section class="dl-hit">' +
              '<h4 class="dl-hit-head"><span>' + g.t.catalogNo + '　' + esc(g.t.name) + '</span>' +
              '<em>' + g.rows.length + ' 项</em></h4>' +
              detailTable(g.rows, kw, i === 0) +
              '</section>'
            );
          })
          .join('');
      }

      /* ---------------- 主绘制 ---------------- */

      function paint() {
        if (destroyed || !DATA) return;
        var kw = state.q.trim();
        var suffix = state.st ? ' · 已筛「' + ST_MAP[state.st].name + '」' : '';

        if (kw) {
          var res = searchGroups(kw);
          bodyEl.innerHTML = searchHtml(kw);
          titleEl.textContent = '搜索结果';
          hintEl.textContent = '覆盖 ' + res.groups.length + ' 类 · ' + res.hits + ' 项' + suffix;
          countEl.textContent = '「' + kw + '」';
          dirTextEl.textContent = '搜索结果';
          dirBtn.title = '搜索结果';
          syncStUI();
          return;
        }

        if (state.view === 'basis') {
          bodyEl.innerHTML = basisHtml();
          titleEl.textContent = '编制依据';
          hintEl.textContent = DATA.basis.filter(function (b) { return !!b.link; }).length + ' 项有官方原文';
          countEl.textContent = DATA.summary;
        } else if (state.view === 'type') {
          var t = DATA.types[state.type];
          var shown = t.items.filter(passSt).length;
          bodyEl.innerHTML = detailTable(t.items, '');
          titleEl.textContent = t.name;
          hintEl.textContent = t.clause + ' · ' +
            (state.st ? '筛出 ' + shown + ' / ' + t.items.length + ' 项' : t.items.length + ' 项');
          countEl.textContent = '第 ' + (state.type + 1) + ' / ' + DATA.types.length + ' 类';
        } else {
          bodyEl.innerHTML = catalogHtml();
          titleEl.textContent = '总目录';
          hintEl.textContent = DATA.version;
          countEl.textContent = DATA.summary;
        }
        dirTextEl.textContent = viewName();
        dirBtn.title = viewName();
        syncStUI();
      }

      /** 只换一个胶囊，不整表重绘（滚动位置、悬停都不丢） */
      function repaintPill(key, k) {
        var btn = bodyEl.querySelector('[data-st="' + key.replace(/"/g, '\\"') + '"]');
        if (!btn) return;
        var s = ST_MAP[k];
        btn.className = 'dl-pill ' + s.cls;
        btn.querySelector('span').textContent = s.name;
      }

      /* ---------------- 事件 ---------------- */

      dirBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openPick(pickEl.hidden);
      });

      pickInEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest && ev.target.closest('[data-jump]');
        if (!btn) return;
        var v = btn.getAttribute('data-jump');
        if (v === 'catalog' || v === 'basis') go(v);
        else go('type', Number(v));
      });

      stDirBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openStDir(stDirEl.hidden);
      });

      stDirInEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest && ev.target.closest('[data-k]');
        if (!btn) return;
        applySt(btn.getAttribute('data-k'));
      });

      spInEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest && ev.target.closest('[data-k]');
        if (!btn) return;
        var k = btn.getAttribute('data-k');
        var key = stKey;
        setStatus(key, k);
        if (state.st) paint();                       // 筛选中：不匹配的行要消失
        else repaintPill(key, k);
        openStPick(null);
      });

      bodyEl.addEventListener('click', function (ev) {
        var pill = ev.target.closest && ev.target.closest('[data-st]');
        if (pill) {
          ev.stopPropagation();
          openStPick(pill);
          return;
        }
        var open = ev.target.closest && ev.target.closest('[data-open]');
        if (open) {
          ev.stopPropagation();
          var url = open.getAttribute('data-open');
          if (ctx.api && ctx.api.openUrl) ctx.api.openUrl(url).catch(function () {});
          else window.open(url, '_blank', 'noopener');
          return;
        }
        var row = ev.target.closest && ev.target.closest('[data-type]');
        if (!row) return;
        go('type', Number(row.getAttribute('data-type')));
      });

      bodyEl.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        var row = ev.target.closest && ev.target.closest('[data-type]');
        if (!row) return;
        ev.preventDefault();
        go('type', Number(row.getAttribute('data-type')));
      });

      // 卡片滚动时收起胶囊面板，免得飘在半空
      bodyEl.addEventListener('scroll', function () {
        if (!spEl.hidden) openStPick(null);
      });

      var timer = null;
      searchEl.addEventListener('input', function () {
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(function () {
          state.q = searchEl.value;
          paint();
          bodyEl.scrollTop = 0;
        }, 140);
      });

      searchEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') {
          searchEl.value = '';
          state.q = '';
          paint();
        }
      });

      function onDocClick(ev) {
        if (!pickEl.hidden && !pickEl.contains(ev.target) && !dirBtn.contains(ev.target)) openPick(false);
        if (!stDirEl.hidden && !stDirEl.contains(ev.target) && !stDirBtn.contains(ev.target)) openStDir(false);
        if (!spEl.hidden && !spEl.contains(ev.target) && stAnchor && !stAnchor.contains(ev.target)) openStPick(null);
      }

      function onKey(ev) {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
          ev.preventDefault();
          searchEl.focus();
          searchEl.select();
          return;
        }
        if (ev.key === 'Escape') {
          if (!spEl.hidden) {
            openStPick(null);
            return;
          }
          if (!stDirEl.hidden) {
            openStDir(false);
            stDirBtn.focus();
            return;
          }
          if (!pickEl.hidden) {
            openPick(false);
            dirBtn.focus();
          }
        }
      }

      document.addEventListener('click', onDocClick);
      window.addEventListener('keydown', onKey);
      window.addEventListener('resize', function () {
        if (!spEl.hidden) openStPick(null);
      });

      /* ---------------- 启动 ---------------- */

      loadData(ctx)
        .then(function (data) {
          if (destroyed) return null;
          DATA = data;
          // 每项一个稳定的键（搜索结果跨类，靠它认回自己的完成情况）
          DATA.types.forEach(function (t, ti) {
            t.items.forEach(function (r) {
              r.__k = ti + '|' + r.no;
            });
          });
          return ctx.data
            ? ctx.data
                .get(stKeyName())
                .catch(function () {
                  return null;
                })
                .then(function (raw) {
                  if (raw) return { raw: raw, legacy: false };
                  /* 老版本所有工程共用一个 status 键：第一次读到就归入当前工程 */
                  return ctx.data.get(KEY_ST).catch(function () {
                    return null;
                  }).then(function (old) {
                    return { raw: old, legacy: !!old };
                  });
                })
            : Promise.resolve(null);
        })
        .then(function (res) {
          if (destroyed) return;
          var raw = res && res.raw ? res.raw : res;
          if (raw) {
            try {
              STATUS = JSON.parse(raw) || {};
            } catch (e) {
              STATUS = {};
            }
          }
          dirTextEl.textContent = viewName();
          paint();
          /* 从老键搬过来的那份落回本工程的键，之后各工程各读各的 */
          if (res && res.legacy) {
            ctx.data.set(stKeyName(), JSON.stringify(STATUS)).catch(function () {});
            /* 老键搬完就删掉：留着的话，换到另一个工程又会把同一份状态搬过去 */
            ctx.data.delete(KEY_ST).catch(function () {});
            var n = Object.keys(STATUS).length;
            if (n && hintEl) {
              hintEl.textContent =
                '原有 ' + n + ' 项完成状态已归入当前工程「' +
                ((ctx.project && ctx.project.name) || '未命名') + '」';
            }
          }
        })
        .catch(function (e) {
          if (destroyed) return;
          bodyEl.innerHTML = '<div class="dl-empty">资料清单读取失败：' + esc(e && e.message ? e.message : e) + '</div>';
        });

      return function () {
        destroyed = true;
        if (saveTimer) window.clearTimeout(saveTimer);
        document.removeEventListener('click', onDocClick);
        window.removeEventListener('keydown', onKey);
        if (spEl.parentNode) spEl.parentNode.removeChild(spEl);
      };
    },
  });
})();